import { NextFunction, Request, Response } from "express";
import Vendor, { IVendor, IVendorNote } from "../../models/Vendor";
import VendorCategory, { IProfileField, IStandardPackage } from "../../models/VendorCategory";
import VendorBooking from "../../models/VendorBooking";
import User from "../../models/User";
import logger from "../../config/logger";
import { round2 } from "../../services/marketplace/pricing.service";
import { ensureDefaultCategories } from "../../services/vendors/categories.service";
import { markupFor, optionsFor } from "../../services/vendors/pricing.service";
import { notifyRatesDecided, notifyVendorDeclined, notifyVendorStatus } from "../../services/vendors/notifications.service";
import { errMsg, num, slugify, str } from "./shared";

/** /api/admin/vendors — staff review applications, call vendors, activate, approve rates; admins set pricing. */

const note = (req: Request, kind: IVendorNote["kind"], text?: string): IVendorNote => ({
  by: req.user!._id,
  byName: req.user!.name,
  kind,
  text: text || undefined,
  at: new Date()
});

const listRow = (v: IVendor, categoryName?: string) => ({
  _id: v._id,
  slug: v.slug,
  businessName: v.businessName,
  contactName: v.contactName,
  email: v.email,
  phone: v.phone,
  categorySlug: v.categorySlug,
  categoryName,
  status: v.status,
  photoUrl: v.photoUrl,
  baseCity: v.baseCity,
  hasPendingRates: Boolean(v.pendingRates),
  pendingRatesAt: v.pendingRates?.submittedAt,
  ratingAvg: v.ratingAvg,
  ratingCount: v.ratingCount,
  lastCallAt: [...(v.adminNotes || [])].reverse().find((n) => n.kind === "call")?.at,
  createdAt: v.createdAt,
  activatedAt: v.activatedAt
});

/** GET /api/admin/vendors/summary — badge counts for the sidebar / tabs. */
export const getSummary = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const [applications, rateChanges, openRequests, active] = await Promise.all([
      Vendor.countDocuments({ status: { $in: ["pending", "info_requested"] } }),
      Vendor.countDocuments({ status: { $in: ["active", "paused"] }, pendingRates: { $ne: null } }),
      VendorBooking.countDocuments({ status: "requested" }),
      Vendor.countDocuments({ status: "active" })
    ]);
    res.status(200).json({ success: true, summary: { applications, rateChanges, openRequests, active, needsAttention: applications + rateChanges } });
  } catch (error) {
    next(error);
  }
};

/** GET /api/admin/vendors?tab=applications|rates|active|all&category=&q= */
export const listVendors = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    await ensureDefaultCategories();
    const tab = str(req.query.tab, 20) || "applications";
    const filter: Record<string, unknown> = {};
    if (tab === "applications") filter.status = { $in: ["pending", "info_requested"] };
    else if (tab === "rates") Object.assign(filter, { status: { $in: ["active", "paused"] }, pendingRates: { $ne: null } });
    else if (tab === "active") filter.status = { $in: ["active", "paused"] };
    else if (tab === "rejected") filter.status = "rejected";
    if (req.query.category) filter.categorySlug = str(req.query.category, 40);
    let vendors = await Vendor.find(filter).sort(tab === "applications" ? { createdAt: 1 } : { businessName: 1 }).limit(500);
    const q = str(req.query.q, 60).toLowerCase();
    if (q) vendors = vendors.filter((v) => `${v.businessName} ${v.contactName} ${v.email} ${v.phone}`.toLowerCase().includes(q));
    const cats = await VendorCategory.find().select("name").lean();
    const names = new Map(cats.map((c) => [String(c._id), c.name]));
    res.status(200).json({ success: true, vendors: vendors.map((v) => listRow(v, names.get(String(v.category)))) });
  } catch (error) {
    next(error);
  }
};

/** Price table at a few event sizes, so staff can see exactly what customers will pay. */
const pricePreview = (v: IVendor, category: any, rates: IVendor["rates"]) =>
  [20, 50, 100].map((guests) => ({
    guests,
    options: optionsFor(v, category, { guests, hours: 5 }, rates).map((o) => ({
      name: o.name,
      basis: o.basis,
      isStandard: o.isStandard,
      needsQuote: o.needsQuote,
      customerPrice: o.customerPrice,
      vendorPayout: o.vendorPayout,
      commission: o.commission
    }))
  }));

/** GET /api/admin/vendors/:id */
export const getVendor = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const v = await Vendor.findById(req.params.id);
    if (!v) return void errMsg(res, 404, "Vendor not found");
    const category = await VendorCategory.findById(v.category);
    const [bookings, user] = await Promise.all([
      VendorBooking.find({ vendor: v._id }).sort({ date: -1 }).limit(100).lean(),
      User.findById(v.user).select("lastLoginAt createdAt").lean()
    ]);
    res.status(200).json({
      success: true,
      vendor: v.toObject(),
      category,
      lastLoginAt: user?.lastLoginAt,
      markupPct: category ? markupFor(v, category) : null,
      livePreview: category ? pricePreview(v, category, v.rates) : [],
      pendingPreview: category && v.pendingRates ? pricePreview(v, category, v.pendingRates) : null,
      bookings
    });
  } catch (error) {
    next(error);
  }
};

/** POST /api/admin/vendors/:id/notes { text, kind: "call" | "note" } */
export const addNote = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const text = str(req.body?.text, 2000);
    if (!text) return void errMsg(res, 400, "Please write a note");
    const kind = req.body?.kind === "call" ? "call" : "note";
    const v = await Vendor.findByIdAndUpdate(req.params.id, { $push: { adminNotes: note(req, kind, text) } }, { new: true });
    if (!v) return void errMsg(res, 404, "Vendor not found");
    res.status(200).json({ success: true, message: kind === "call" ? "Call logged" : "Note added", adminNotes: v.adminNotes });
  } catch (error) {
    next(error);
  }
};

/** POST /api/admin/vendors/:id/status { action: activate|reject|request_info|pause|resume, reason? } */
export const setStatus = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const v = await Vendor.findById(req.params.id);
    if (!v) return void errMsg(res, 404, "Vendor not found");
    const action = str(req.body?.action, 20);
    const reason = str(req.body?.reason, 1000);

    switch (action) {
      case "activate": {
        const rates = v.pendingRates || v.rates;
        if (!rates || (!rates.standardOptIn && !(rates.services || []).length)) {
          return void errMsg(res, 400, "This vendor has no rates yet — ask them to add a package first.");
        }
        if (v.pendingRates) {
          v.rates = { services: v.pendingRates.services, standardOptIn: v.pendingRates.standardOptIn } as any;
          v.pendingRates = undefined;
        }
        v.status = "active";
        v.statusReason = undefined;
        v.activatedAt = v.activatedAt || new Date();
        v.activatedBy = req.user!._id;
        v.adminNotes.push(note(req, "activated", reason));
        await v.save();
        notifyVendorStatus(v, "activated", reason);
        break;
      }
      case "reject":
        if (!reason) return void errMsg(res, 400, "Please give a reason");
        v.status = "rejected";
        v.statusReason = reason;
        v.adminNotes.push(note(req, "rejected", reason));
        await v.save();
        notifyVendorStatus(v, "rejected", reason);
        break;
      case "request_info":
        if (!reason) return void errMsg(res, 400, "Tell the vendor what's missing");
        v.status = "info_requested";
        v.statusReason = reason;
        v.adminNotes.push(note(req, "info_requested", reason));
        await v.save();
        notifyVendorStatus(v, "info_requested", reason);
        break;
      case "pause":
        if (v.status !== "active") return void errMsg(res, 400, "Only live vendors can be paused");
        v.status = "paused";
        v.statusReason = reason || undefined;
        v.adminNotes.push(note(req, "paused", reason));
        await v.save();
        notifyVendorStatus(v, "paused", reason);
        break;
      case "resume":
        if (v.status !== "paused") return void errMsg(res, 400, "This vendor isn't paused");
        v.status = "active";
        v.statusReason = undefined;
        v.adminNotes.push(note(req, "resumed", reason));
        await v.save();
        break;
      default:
        return void errMsg(res, 400, "Unknown action");
    }
    logger.info(`[VENDORS] ${req.user!.name} → ${action} ${v.businessName}`);
    res.status(200).json({ success: true, message: `Vendor ${v.status.replace("_", " ")}`, vendor: v });
  } catch (error) {
    next(error);
  }
};

/** POST /api/admin/vendors/:id/rates { approve: boolean, reason? } */
export const decideRates = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const v = await Vendor.findById(req.params.id);
    if (!v) return void errMsg(res, 404, "Vendor not found");
    if (!v.pendingRates) return void errMsg(res, 400, "There's no rate change waiting");
    const approve = req.body?.approve === true;
    const reason = str(req.body?.reason, 1000);
    if (!approve && !reason) return void errMsg(res, 400, "Please give the vendor a reason");
    if (approve) v.rates = { services: v.pendingRates.services, standardOptIn: v.pendingRates.standardOptIn } as any;
    v.pendingRates = undefined;
    v.adminNotes.push(note(req, approve ? "rates_approved" : "rates_rejected", reason));
    await v.save();
    // Pending applications have their rates approved by "Activate"; only notify live vendors here.
    if (v.status === "active" || v.status === "paused") notifyRatesDecided(v, approve, reason);
    res.status(200).json({ success: true, message: approve ? "New rates are live" : "Rate change rejected", vendor: v });
  } catch (error) {
    next(error);
  }
};

/** PATCH /api/admin/vendors/:id — staff fix-ups to a profile (not money). */
export const updateVendor = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const v = await Vendor.findById(req.params.id);
    if (!v) return void errMsg(res, 404, "Vendor not found");
    const b = req.body || {};
    for (const k of ["businessName", "contactName", "phone", "bio", "baseCity", "serviceArea", "instagram", "website"] as const) {
      if (b[k] !== undefined) (v as any)[k] = str(b[k], k === "bio" ? 3000 : 300);
    }
    if (b.minGuests !== undefined) v.minGuests = num(b.minGuests, 1, 10000) ?? v.minGuests;
    if (b.maxGuests !== undefined) v.maxGuests = Math.max(v.minGuests, num(b.maxGuests, 1, 10000) ?? v.maxGuests);
    await v.save();
    res.status(200).json({ success: true, message: "Vendor updated", vendor: v });
  } catch (error) {
    next(error);
  }
};

/** PATCH /api/admin/vendors/:id/markup { markupPct | null } — admin only. */
export const setVendorMarkup = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const v = await Vendor.findById(req.params.id);
    if (!v) return void errMsg(res, 404, "Vendor not found");
    const raw = req.body?.markupPct;
    v.markupPctOverride = raw === null || raw === "" ? undefined : num(raw, 0, 300);
    await v.save();
    res.status(200).json({ success: true, message: "Markup saved", vendor: v });
  } catch (error) {
    next(error);
  }
};

/** DELETE /api/admin/vendors/:id — admin only; refused once the vendor has paid bookings. */
export const deleteVendor = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const v = await Vendor.findById(req.params.id);
    if (!v) return void errMsg(res, 404, "Vendor not found");
    if (await VendorBooking.exists({ vendor: v._id, status: { $in: ["deposit_paid", "paid", "completed"] } })) {
      return void errMsg(res, 409, "This vendor has paid bookings — pause them instead.");
    }
    await VendorBooking.deleteMany({ vendor: v._id });
    await User.deleteOne({ _id: v.user, role: "vendor" });
    await v.deleteOne();
    res.status(200).json({ success: true, message: "Vendor deleted" });
  } catch (error) {
    next(error);
  }
};

/* ─── Categories & pricing (admin) ─────────────────────────────────── */

export const listCategoriesAdmin = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    await ensureDefaultCategories();
    const categories = await VendorCategory.find().sort({ sortOrder: 1, name: 1 });
    const counts = await Vendor.aggregate([{ $match: { status: "active" } }, { $group: { _id: "$category", n: { $sum: 1 } } }]);
    const byId = new Map(counts.map((c: any) => [String(c._id), c.n]));
    res.status(200).json({ success: true, categories: categories.map((c) => ({ ...c.toObject(), activeVendors: byId.get(String(c._id)) || 0 })) });
  } catch (error) {
    next(error);
  }
};

const cleanPackages = (raw: unknown): IStandardPackage[] =>
  (Array.isArray(raw) ? raw : []).slice(0, 10).flatMap((p: any) => {
    const name = str(p?.name, 120);
    if (!name) return [];
    const minGuests = num(p?.minGuests, 1, 100000) ?? 1;
    return [
      {
        ...(p?._id ? { _id: p._id } : {}),
        name,
        description: str(p?.description, 500),
        minGuests,
        maxGuests: Math.max(minGuests, num(p?.maxGuests, 1, 100000) ?? 1000),
        mode: p?.mode === "hourly" ? "hourly" : "flat",
        hours: num(p?.hours, 1, 24) ?? 5,
        minHours: num(p?.minHours, 1, 24) ?? 1,
        customerPrice: num(p?.customerPrice, 0, 1e6) ?? 0,
        vendorPayout: Math.min(num(p?.vendorPayout, 0, 1e6) ?? 0, num(p?.customerPrice, 0, 1e6) ?? 0),
        extraHourCustomer: num(p?.extraHourCustomer, 0, 1e5) ?? 0,
        extraHourVendor: Math.min(num(p?.extraHourVendor, 0, 1e5) ?? 0, num(p?.extraHourCustomer, 0, 1e5) ?? 0)
      } as IStandardPackage
    ];
  });

const cleanFields = (raw: unknown): IProfileField[] =>
  (Array.isArray(raw) ? raw : []).slice(0, 30).flatMap((f: any) => {
    const label = str(f?.label, 120);
    if (!label) return [];
    const type = ["text", "textarea", "select", "multiselect", "number", "boolean"].includes(f?.type) ? f.type : "text";
    return [
      {
        key: str(f?.key, 40) || slugify(label).replace(/-/g, "_"),
        label,
        type,
        options: Array.isArray(f?.options) ? f.options.map((o: unknown) => str(o, 80)).filter(Boolean).slice(0, 40) : [],
        required: f?.required === true,
        showOnCard: f?.showOnCard === true,
        placeholder: str(f?.placeholder, 200),
        help: str(f?.help, 300)
      }
    ];
  });

/** PATCH /api/admin/vendors/categories/:id — markup %, deposit %, standard packages, profile questions. */
export const updateCategory = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const c = await VendorCategory.findById(req.params.id);
    if (!c) return void errMsg(res, 404, "Category not found");
    const b = req.body || {};
    if (b.name !== undefined && str(b.name, 60)) c.name = str(b.name, 60);
    if (b.tagline !== undefined) c.tagline = str(b.tagline, 160);
    if (b.icon !== undefined) c.icon = str(b.icon, 30) || c.icon;
    if (b.active !== undefined) c.active = b.active === true;
    if (b.sortOrder !== undefined) c.sortOrder = num(b.sortOrder, 0, 100) ?? c.sortOrder;
    if (b.markupPct !== undefined) c.markupPct = num(b.markupPct, 0, 300) ?? c.markupPct;
    if (b.depositPct !== undefined) c.depositPct = num(b.depositPct, 1, 100) ?? c.depositPct;
    if (b.responseHours !== undefined) c.responseHours = num(b.responseHours, 1, 168) ?? c.responseHours;
    if (b.standardPackages !== undefined) c.standardPackages = cleanPackages(b.standardPackages) as any;
    if (b.profileFields !== undefined) c.profileFields = cleanFields(b.profileFields) as any;
    await c.save();
    logger.info(`[VENDORS] ${req.user!.name} updated category ${c.slug}`);
    res.status(200).json({ success: true, message: "Category saved", category: c });
  } catch (error) {
    next(error);
  }
};

/** POST /api/admin/vendors/categories — add a new category (e.g. Bartender, Decor). */
export const createCategory = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const name = str(req.body?.name, 60);
    if (!name) return void errMsg(res, 400, "Please enter a category name");
    const slug = slugify(str(req.body?.slug, 40) || name);
    if (await VendorCategory.exists({ slug })) return void errMsg(res, 409, "A category with this name already exists");
    const c = await VendorCategory.create({
      name,
      slug,
      tagline: str(req.body?.tagline, 160),
      icon: str(req.body?.icon, 30) || "sparkles",
      markupPct: num(req.body?.markupPct, 0, 300) ?? 25,
      depositPct: num(req.body?.depositPct, 1, 100) ?? 100,
      sortOrder: 50,
      profileFields: cleanFields(req.body?.profileFields),
      standardPackages: []
    });
    res.status(201).json({ success: true, message: "Category created", category: c });
  } catch (error) {
    next(error);
  }
};

/* ─── Bookings (all vendors) ───────────────────────────────────────── */

/** GET /api/admin/vendors/bookings?status= */
export const listAllBookings = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const status = str(req.query.status, 20);
    const filter: Record<string, unknown> = {};
    if (status === "open") filter.status = { $in: ["requested", "accepted"] };
    else if (status === "confirmed") filter.status = { $in: ["deposit_paid", "paid"] };
    else if (status) filter.status = status;
    const rows = await VendorBooking.find(filter).sort({ date: -1, createdAt: -1 }).limit(500).lean();
    const totals = rows
      .filter((r) => ["deposit_paid", "paid", "completed"].includes(r.status))
      .reduce(
        (t, r) => ({ customer: t.customer + r.customerPrice, vendor: t.vendor + r.vendorPayout, tropica: t.tropica + r.commission, collected: t.collected + r.amountPaid }),
        { customer: 0, vendor: 0, tropica: 0, collected: 0 }
      );
    res.status(200).json({
      success: true,
      bookings: rows,
      totals: { customer: round2(totals.customer), vendor: round2(totals.vendor), tropica: round2(totals.tropica), collected: round2(totals.collected) }
    });
  } catch (error) {
    next(error);
  }
};

/** POST /api/admin/vendors/bookings/:id/decline — staff backup when a vendor can't be reached. */
export const staffDecline = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const b = await VendorBooking.findById(req.params.id);
    if (!b) return void errMsg(res, 404, "Booking not found");
    if (!["requested", "accepted"].includes(b.status)) return void errMsg(res, 409, "Only unpaid requests can be declined here");
    b.status = "declined";
    b.declineReason = str(req.body?.reason, 500) || "The vendor isn't available";
    b.respondedAt = new Date();
    b.respondedByRole = "staff";
    await b.save();
    const v = await Vendor.findById(b.vendor);
    if (v) notifyVendorDeclined(b, v);
    res.status(200).json({ success: true, message: "Request declined", booking: b });
  } catch (error) {
    next(error);
  }
};

/** POST /api/admin/vendors/bookings/:id/payout { reference } — admin marks the vendor paid. */
export const markPayoutPaid = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const b = await VendorBooking.findById(req.params.id);
    if (!b) return void errMsg(res, 404, "Booking not found");
    if (!["deposit_paid", "paid", "completed"].includes(b.status)) return void errMsg(res, 409, "The customer hasn't paid this booking");
    b.payout = { status: "paid", paidAt: new Date(), reference: str(req.body?.reference, 200) || undefined, paidBy: req.user!._id };
    await b.save();
    res.status(200).json({ success: true, message: "Payout marked as paid", booking: b });
  } catch (error) {
    next(error);
  }
};
