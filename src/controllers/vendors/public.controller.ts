import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import User from "../../models/User";
import Vendor from "../../models/Vendor";
import VendorCategory, { IVendorCategory } from "../../models/VendorCategory";
import logger from "../../config/logger";
import { ensureDefaultCategories } from "../../services/vendors/categories.service";
import { busyVendorIds } from "../../services/vendors/booking.service";
import { notifyVendorApplied } from "../../services/vendors/notifications.service";
import {
  cleanDetails,
  cleanRates,
  cleanVideoLinks,
  errMsg,
  isYmd,
  num,
  str,
  toPublicVendor,
  uniqueVendorSlug,
  uploadImage
} from "./shared";

/** Public vendor marketplace: categories, browse, profile, and the "Join as a vendor" signup. */

const publicCategory = (c: IVendorCategory) => ({
  _id: c._id,
  name: c.name,
  slug: c.slug,
  icon: c.icon,
  tagline: c.tagline,
  profileFields: c.profileFields,
  standardPackages: (c.standardPackages || []).map((p) => ({
    _id: p._id,
    name: p.name,
    description: p.description,
    minGuests: p.minGuests,
    maxGuests: p.maxGuests,
    mode: p.mode,
    hours: p.hours,
    // Vendors see what they'd earn when choosing to opt in
    vendorPayout: p.vendorPayout,
    extraHourVendor: p.extraHourVendor,
    customerPrice: p.customerPrice
  })),
  markupPct: c.markupPct
});

/** GET /api/vendors/categories */
export const listCategories = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    await ensureDefaultCategories();
    const categories = await VendorCategory.find({ active: true }).sort({ sortOrder: 1, name: 1 });
    res.status(200).json({ success: true, categories: categories.map(publicCategory) });
  } catch (error) {
    next(error);
  }
};

const nyToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);

/**
 * GET /api/vendors?category=dj&date=2026-12-20&guests=40&hours=5&q=afro
 * Active vendors only. With a date, vendors who are off, blocked, booked or inside their lead time are left out.
 */
export const listVendors = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    await ensureDefaultCategories();
    const categorySlug = str(req.query.category, 40);
    const date = isYmd(req.query.date) ? (req.query.date as string) : undefined;
    const guests = num(req.query.guests, 1, 10000) ?? 0;
    const hours = num(req.query.hours, 1, 24) ?? 5;
    const q = str(req.query.q, 60).toLowerCase();

    const categories = await VendorCategory.find(categorySlug ? { slug: categorySlug, active: true } : { active: true });
    const byId = new Map(categories.map((c) => [String(c._id), c]));
    const filter: Record<string, unknown> = { status: "active", category: { $in: categories.map((c) => c._id) } };
    if (guests) {
      filter.minGuests = { $lte: guests };
      filter.maxGuests = { $gte: guests };
    }
    let vendors = await Vendor.find(filter).sort({ ratingAvg: -1, activatedAt: 1 }).limit(200);

    if (date) {
      const busy = await busyVendorIds(date);
      const day = new Date(`${date}T12:00:00Z`).getUTCDay();
      const lead = daysBetween(nyToday(), date);
      vendors = vendors.filter(
        (v) =>
          !busy.has(String(v._id)) &&
          (!v.availableDays?.length || v.availableDays.includes(day)) &&
          !(v.blockedDates || []).includes(date) &&
          lead >= (v.leadTimeDays || 0)
      );
    }
    if (q) {
      vendors = vendors.filter((v) => `${v.businessName} ${v.bio || ""} ${JSON.stringify(v.details || {})}`.toLowerCase().includes(q));
    }

    const ev = guests ? { guests, hours } : undefined;
    const list = vendors
      .map((v) => {
        const c = byId.get(String(v.category));
        return c ? toPublicVendor(v, c, ev) : null;
      })
      .filter((v): v is NonNullable<typeof v> => Boolean(v))
      // In an event context, hide vendors with nothing to offer at this size
      .filter((v) => !ev || v.options.length > 0);

    res.status(200).json({ success: true, vendors: list });
  } catch (error) {
    next(error);
  }
};

/** GET /api/vendors/profile/:slug?guests=&hours= */
export const getVendorProfile = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const vendor = await Vendor.findOne({ slug: String(req.params.slug).toLowerCase(), status: "active" });
    if (!vendor) return void errMsg(res, 404, "Vendor not found");
    const category = await VendorCategory.findById(vendor.category);
    if (!category) return void errMsg(res, 404, "Vendor not found");
    const guests = num(req.query.guests, 1, 10000) ?? Math.max(vendor.minGuests || 1, 20);
    const hours = num(req.query.hours, 1, 24) ?? 5;
    res.status(200).json({ success: true, vendor: toPublicVendor(vendor, category, { guests, hours }) });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/vendors/apply — website signup. Creates the vendor's login (role "vendor") and a
 * PENDING profile; admin is emailed/texted and activates it after calling the vendor.
 */
export const applyAsVendor = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    await ensureDefaultCategories();
    const b = req.body || {};
    const name = str(b.contactName, 100);
    const email = str(b.email, 200).toLowerCase();
    const phone = str(b.phone, 30);
    const password = typeof b.password === "string" ? b.password : "";
    const businessName = str(b.businessName, 120) || name;

    if (!name) return void errMsg(res, 400, "Please enter your name");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return void errMsg(res, 400, "Please enter a valid email address");
    if (phone.replace(/\D/g, "").length < 10) return void errMsg(res, 400, "Please enter a valid phone number");
    if (password.length < 8) return void errMsg(res, 400, "Password must be at least 8 characters");
    if (b.agreeToTerms !== true) return void errMsg(res, 400, "Please accept the vendor terms");

    const category = await VendorCategory.findOne({ slug: str(b.categorySlug, 40), active: true });
    if (!category) return void errMsg(res, 400, "Please choose what service you offer");

    if (await User.exists({ email })) {
      return void errMsg(res, 409, "An account with this email already exists. Please sign in at /vendor-login or use another email.");
    }

    const { details, missing } = cleanDetails(b.details, category);
    if (missing.length) return void errMsg(res, 400, `Please fill in: ${missing.join(", ")}`);
    const rates = cleanRates(b.rates);
    if (!rates.standardOptIn && !rates.services.length) return void errMsg(res, 400, "Please add at least one package or rate");

    // Images first, so a failed upload doesn't leave a half-made account behind
    const photoUrl = (await uploadImage(b.photoUrl, "profile", 600)) || undefined;
    const coverUrl = (await uploadImage(b.coverUrl, "cover", 1800)) || undefined;
    const photos: string[] = [];
    for (const p of (Array.isArray(b.photos) ? b.photos : []).slice(0, 8)) {
      const url = await uploadImage(p, "gallery");
      if (url) photos.push(url);
    }

    const user = await User.create({ name, email, password, role: "vendor" });
    let vendor;
    try {
      const minGuests = num(b.minGuests, 1, 10000) ?? 1;
      vendor = await Vendor.create({
        user: user._id,
        category: category._id,
        categorySlug: category.slug,
        businessName,
        slug: await uniqueVendorSlug(businessName),
        contactName: name,
        email,
        phone,
        bio: str(b.bio, 3000),
        yearsExperience: num(b.yearsExperience, 0, 80),
        instagram: str(b.instagram, 200),
        website: str(b.website, 300),
        details,
        photoUrl,
        coverUrl,
        photos,
        videoLinks: cleanVideoLinks(b.videoLinks),
        baseCity: str(b.baseCity, 120),
        serviceArea: str(b.serviceArea, 300),
        travelsUpToMiles: num(b.travelsUpToMiles, 0, 1000),
        minGuests,
        maxGuests: Math.max(minGuests, num(b.maxGuests, 1, 10000) ?? 500),
        rates: { services: [], standardOptIn: false },
        pendingRates: { ...rates, submittedAt: new Date() },
        availableDays: Array.isArray(b.availableDays)
          ? b.availableDays.map(Number).filter((d: number) => d >= 0 && d <= 6)
          : [0, 1, 2, 3, 4, 5, 6],
        status: "pending",
        agreedToTermsAt: new Date()
      });
    } catch (err) {
      await User.deleteOne({ _id: user._id });
      throw err;
    }
    await User.updateOne({ _id: user._id }, { $set: { vendor: vendor._id } });

    logger.info(`[VENDORS] New application: ${vendor.businessName} (${category.slug})`);
    notifyVendorApplied(vendor, category.name);

    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET as string, { algorithm: "HS256", expiresIn: "7d" });
    res.status(201).json({
      success: true,
      message: "Application received! Our team will call you to activate your profile.",
      token,
      user: { id: user._id, name: user.name, email: user.email, role: user.role }
    });
  } catch (error) {
    next(error);
  }
};
