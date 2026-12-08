import { NextFunction, Request, Response } from "express";
import Vendor, { IVendor } from "../../models/Vendor";
import VendorCategory from "../../models/VendorCategory";
import VendorBooking from "../../models/VendorBooking";
import logger from "../../config/logger";
import { round2 } from "../../services/marketplace/pricing.service";
import { depositFor, markupFor, optionsFor, priceQuote } from "../../services/vendors/pricing.service";
import { isVendorFree } from "../../services/vendors/booking.service";
import { notifyRatesSubmitted, notifyVendorAccepted, notifyVendorDeclined } from "../../services/vendors/notifications.service";
import { cleanDetails, cleanRates, cleanVideoLinks, errMsg, isYmd, num, str, toVendorBooking, uploadImage } from "./shared";

/** Vendor portal API (role "vendor"). Every handler is scoped to the vendor's own profile. */

const myVendor = (req: Request) => Vendor.findById(req.user!.vendor);

const ownerView = (v: IVendor) => ({
  _id: v._id,
  slug: v.slug,
  status: v.status,
  statusReason: v.statusReason,
  businessName: v.businessName,
  contactName: v.contactName,
  email: v.email,
  phone: v.phone,
  bio: v.bio,
  yearsExperience: v.yearsExperience,
  instagram: v.instagram,
  website: v.website,
  details: v.details || {},
  photoUrl: v.photoUrl,
  coverUrl: v.coverUrl,
  photos: v.photos,
  videoLinks: v.videoLinks,
  baseCity: v.baseCity,
  serviceArea: v.serviceArea,
  travelsUpToMiles: v.travelsUpToMiles,
  minGuests: v.minGuests,
  maxGuests: v.maxGuests,
  rates: v.rates,
  pendingRates: v.pendingRates,
  availableDays: v.availableDays,
  blockedDates: v.blockedDates,
  leadTimeDays: v.leadTimeDays,
  ratingAvg: v.ratingAvg,
  ratingCount: v.ratingCount,
  activatedAt: v.activatedAt,
  createdAt: v.createdAt
});

/** GET /api/vendors/portal/me */
export const getMe = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const v = await myVendor(req);
    if (!v) return void errMsg(res, 404, "Vendor profile not found");
    const category = await VendorCategory.findById(v.category);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    const [openRequests, upcoming, earnedAgg] = await Promise.all([
      VendorBooking.countDocuments({ vendor: v._id, status: "requested" }),
      VendorBooking.countDocuments({ vendor: v._id, status: { $in: ["accepted", "deposit_paid", "paid"] }, date: { $gte: today } }),
      VendorBooking.aggregate([
        { $match: { vendor: v._id, status: { $in: ["deposit_paid", "paid", "completed"] } } },
        { $group: { _id: "$payout.status", total: { $sum: "$vendorPayout" } } }
      ])
    ]);
    const earned = Object.fromEntries(earnedAgg.map((r: any) => [r._id, round2(r.total)]));
    // How customers see each package (sample: 30 guests, 5 hours), so the vendor understands the markup
    const preview = category ? optionsFor(v, category, { guests: Math.max(v.minGuests || 1, 30), hours: 5 }, v.pendingRates || v.rates) : [];
    res.status(200).json({
      success: true,
      vendor: ownerView(v),
      category: category && {
        _id: category._id,
        name: category.name,
        slug: category.slug,
        profileFields: category.profileFields,
        standardPackages: category.standardPackages,
        markupPct: markupFor(v, category)
      },
      stats: { openRequests, upcoming, payoutPending: earned.pending || 0, payoutPaid: earned.paid || 0 },
      preview
    });
  } catch (error) {
    next(error);
  }
};

/** PATCH /api/vendors/portal/profile — profile text, details and media (live straight away). */
export const updateProfile = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const v = await myVendor(req);
    if (!v) return void errMsg(res, 404, "Vendor profile not found");
    const category = await VendorCategory.findById(v.category);
    if (!category) return void errMsg(res, 404, "Category not found");
    const b = req.body || {};

    if (b.details !== undefined) {
      const { details, missing } = cleanDetails(b.details, category);
      if (missing.length) return void errMsg(res, 400, `Please fill in: ${missing.join(", ")}`);
      v.details = details;
      v.markModified("details");
    }
    if (b.businessName !== undefined && str(b.businessName, 120)) v.businessName = str(b.businessName, 120);
    if (b.contactName !== undefined && str(b.contactName, 100)) v.contactName = str(b.contactName, 100);
    if (b.phone !== undefined && str(b.phone, 30).replace(/\D/g, "").length >= 10) v.phone = str(b.phone, 30);
    for (const k of ["bio", "instagram", "website", "baseCity", "serviceArea"] as const) {
      if (b[k] !== undefined) (v as any)[k] = str(b[k], k === "bio" ? 3000 : 300);
    }
    if (b.yearsExperience !== undefined) v.yearsExperience = num(b.yearsExperience, 0, 80);
    if (b.travelsUpToMiles !== undefined) v.travelsUpToMiles = num(b.travelsUpToMiles, 0, 1000);
    if (b.minGuests !== undefined) v.minGuests = num(b.minGuests, 1, 10000) ?? v.minGuests;
    if (b.maxGuests !== undefined) v.maxGuests = Math.max(v.minGuests, num(b.maxGuests, 1, 10000) ?? v.maxGuests);
    if (b.photoUrl !== undefined) v.photoUrl = (await uploadImage(b.photoUrl, "profile", 600)) || undefined;
    if (b.coverUrl !== undefined) v.coverUrl = (await uploadImage(b.coverUrl, "cover", 1800)) || undefined;
    if (Array.isArray(b.photos)) {
      const photos: string[] = [];
      for (const p of b.photos.slice(0, 12)) {
        const url = await uploadImage(p, "gallery");
        if (url) photos.push(url);
      }
      v.photos = photos;
    }
    if (b.videoLinks !== undefined) v.videoLinks = cleanVideoLinks(b.videoLinks);

    // Admin asked for more info → back in the review queue once the vendor updates.
    if (v.status === "info_requested") {
      v.status = "pending";
      v.adminNotes.push({ kind: "note", text: "Vendor updated their profile after the info request.", at: new Date() });
    }
    await v.save();
    res.status(200).json({ success: true, message: "Profile saved", vendor: ownerView(v) });
  } catch (error) {
    next(error);
  }
};

/** PUT /api/vendors/portal/rates — submit new rates/packages; admin must approve before they go live. */
export const submitRates = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const v = await myVendor(req);
    if (!v) return void errMsg(res, 404, "Vendor profile not found");
    const rates = cleanRates(req.body?.rates);
    if (!rates.standardOptIn && !rates.services.length) return void errMsg(res, 400, "Please add at least one package or rate");
    v.pendingRates = { ...rates, submittedAt: new Date(), note: str(req.body?.note, 500) } as any;
    await v.save();
    // A live vendor changing prices needs a fresh approval → tell admin. (New applications are reviewed with the profile.)
    if (v.status === "active" || v.status === "paused") notifyRatesSubmitted(v);
    res.status(200).json({
      success: true,
      message: v.status === "active" ? "Rates sent for approval. Your current rates stay live until Tropica approves." : "Rates saved.",
      vendor: ownerView(v)
    });
  } catch (error) {
    next(error);
  }
};

/** DELETE /api/vendors/portal/rates/pending — withdraw a rate change. */
export const withdrawRates = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const v = await myVendor(req);
    if (!v) return void errMsg(res, 404, "Vendor profile not found");
    if (v.status !== "active" && v.status !== "paused") return void errMsg(res, 400, "Your rates are reviewed together with your application.");
    v.pendingRates = undefined;
    await v.save();
    res.status(200).json({ success: true, message: "Rate change withdrawn", vendor: ownerView(v) });
  } catch (error) {
    next(error);
  }
};

/** PATCH /api/vendors/portal/availability */
export const updateAvailability = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const v = await myVendor(req);
    if (!v) return void errMsg(res, 404, "Vendor profile not found");
    const b = req.body || {};
    if (Array.isArray(b.availableDays)) v.availableDays = [...new Set<number>(b.availableDays.map(Number).filter((d: number) => d >= 0 && d <= 6))];
    if (Array.isArray(b.blockedDates)) v.blockedDates = [...new Set<string>(b.blockedDates.filter(isYmd))].sort().slice(0, 400);
    if (b.leadTimeDays !== undefined) v.leadTimeDays = num(b.leadTimeDays, 0, 90) ?? v.leadTimeDays;
    await v.save();
    res.status(200).json({ success: true, message: "Availability saved", vendor: ownerView(v) });
  } catch (error) {
    next(error);
  }
};

/** POST /api/vendors/portal/media — single image upload (returns a URL). */
export const uploadMedia = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const url = await uploadImage(req.body?.imageBase64, "gallery");
    if (!url) return void errMsg(res, 400, "Please upload an image file");
    res.status(200).json({ success: true, url });
  } catch (error) {
    next(error);
  }
};

/* ─── Requests & bookings ───────────────────────────────────────────── */

/** GET /api/vendors/portal/requests?status=requested|answered */
export const listRequests = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const vendorId = req.user!.vendor;
    const answered = req.query.status === "answered";
    const [rows, waiting] = await Promise.all([
      VendorBooking.find({ vendor: vendorId, status: answered ? { $ne: "requested" } : "requested" })
        .sort(answered ? { updatedAt: -1 } : { date: 1 })
        .limit(200),
      VendorBooking.countDocuments({ vendor: vendorId, status: "requested" })
    ]);
    res.status(200).json({ success: true, requests: rows.map(toVendorBooking), waiting });
  } catch (error) {
    next(error);
  }
};

/** POST /api/vendors/portal/requests/:id/accept { message?, quotePayout? } */
export const acceptRequest = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const v = await myVendor(req);
    if (!v) return void errMsg(res, 404, "Vendor profile not found");
    const b = await VendorBooking.findOne({ _id: req.params.id, vendor: v._id });
    if (!b) return void errMsg(res, 404, "Request not found");
    if (b.status !== "requested") return void errMsg(res, 409, "This request was already answered.");
    if (!(await isVendorFree(v, b.date, b.startMin, b.endMin, String(b._id)))) {
      return void errMsg(res, 409, "You already have a confirmed booking at this time.");
    }

    if (b.needsQuote) {
      const payout = num(req.body?.quotePayout, 1, 1e6);
      if (!payout) return void errMsg(res, 400, "Please enter your price for this event");
      const category = await VendorCategory.findById(b.category);
      const q = priceQuote(payout, category ? markupFor(v, category) : b.markupPct);
      b.vendorPayout = q.vendorPayout;
      b.customerPrice = q.customerPrice;
      b.commission = q.commission;
      const d = depositFor(q.customerPrice, b.depositPct);
      b.depositAmount = d.depositAmount;
      b.remainingAmount = q.customerPrice;
    }
    b.status = "accepted";
    b.respondedAt = new Date();
    b.respondedByRole = "vendor";
    b.vendorMessage = str(req.body?.message, 1000) || undefined;
    await b.save();
    notifyVendorAccepted(b, v);
    logger.info(`[VENDORS] ${v.businessName} accepted ${b.bookingNumber}`);
    res.status(200).json({ success: true, message: "Accepted — the customer has been sent a payment link.", request: toVendorBooking(b) });
  } catch (error) {
    next(error);
  }
};

/** POST /api/vendors/portal/requests/:id/decline { reason } */
export const declineRequest = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const v = await myVendor(req);
    if (!v) return void errMsg(res, 404, "Vendor profile not found");
    const b = await VendorBooking.findOne({ _id: req.params.id, vendor: v._id });
    if (!b) return void errMsg(res, 404, "Request not found");
    if (b.status !== "requested") return void errMsg(res, 409, "This request was already answered.");
    b.status = "declined";
    b.declineReason = str(req.body?.reason, 500) || "Not available";
    b.respondedAt = new Date();
    b.respondedByRole = "vendor";
    await b.save();
    notifyVendorDeclined(b, v);
    res.status(200).json({ success: true, message: "Declined — the customer has been told.", request: toVendorBooking(b) });
  } catch (error) {
    next(error);
  }
};

/** GET /api/vendors/portal/bookings?when=upcoming|past */
export const listBookings = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    const past = req.query.when === "past";
    const rows = await VendorBooking.find({
      vendor: req.user!.vendor,
      status: past ? { $in: ["completed", "paid", "deposit_paid", "cancelled"] } : { $in: ["accepted", "deposit_paid", "paid"] },
      date: past ? { $lt: today } : { $gte: today }
    })
      .sort({ date: past ? -1 : 1 })
      .limit(300);
    res.status(200).json({ success: true, bookings: rows.map(toVendorBooking) });
  } catch (error) {
    next(error);
  }
};
