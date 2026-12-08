import { v2 as cloudinary } from "cloudinary";
import { Response } from "express";
import Vendor, { IVendor, IVendorRates, IVendorService } from "../../models/Vendor";
import type { IVendorCategory } from "../../models/VendorCategory";
import type { IVendorBooking } from "../../models/VendorBooking";
import { optionsFor } from "../../services/vendors/pricing.service";

export const errMsg = (res: Response, code: number, message: string) => res.status(code).json({ success: false, message });

export const str = (v: unknown, max = 500): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
export const num = (v: unknown, min = 0, max = 1e7): number | undefined => {
  const n = Number(v);
  if (v === "" || v == null || !Number.isFinite(n)) return undefined;
  return Math.min(max, Math.max(min, n));
};
export const isYmd = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
export const toMin = (hhmm?: string): number | undefined => {
  if (!hhmm || !/^\d{1,2}:\d{2}$/.test(hhmm)) return undefined;
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};
export const minToHHMM = (m: number) => `${String(Math.floor((m / 60) % 24)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_-]+/g, "-")
    .slice(0, 60) || "vendor";

export const uniqueVendorSlug = async (name: string, ignoreId?: string) => {
  const base = slugify(name);
  let slug = base;
  for (let i = 2; await Vendor.exists({ slug, ...(ignoreId ? { _id: { $ne: ignoreId } } : {}) }); i++) slug = `${base}-${i}`;
  return slug;
};

/** Keep only answers to the category's own questions, typed by field. */
export const cleanDetails = (raw: unknown, category: IVendorCategory): { details: Record<string, unknown>; missing: string[] } => {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const details: Record<string, unknown> = {};
  const missing: string[] = [];
  for (const f of category.profileFields || []) {
    const v = src[f.key];
    let val: unknown;
    switch (f.type) {
      case "multiselect":
        val = Array.isArray(v) ? v.map((x) => str(x, 80)).filter((x) => x && (!f.options?.length || f.options.includes(x))).slice(0, 30) : [];
        if (f.required && !(val as string[]).length) missing.push(f.label);
        break;
      case "select":
        val = str(v, 120);
        if (val && f.options?.length && !f.options.includes(val as string)) val = "";
        if (f.required && !val) missing.push(f.label);
        break;
      case "number":
        val = num(v, 0, 100000);
        if (f.required && val == null) missing.push(f.label);
        break;
      case "boolean":
        val = v === true || v === "true";
        break;
      case "textarea":
        val = str(v, 3000);
        if (f.required && !val) missing.push(f.label);
        break;
      default:
        val = str(v, 300);
        if (f.required && !val) missing.push(f.label);
    }
    if (val !== undefined && val !== "") details[f.key] = val;
  }
  return { details, missing };
};

export const cleanServices = (raw: unknown): IVendorService[] => {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 12).flatMap((s: any) => {
    const name = str(s?.name, 120);
    if (!name) return [];
    const mode = ["flat", "hourly", "per_guest", "quote"].includes(s?.mode) ? s.mode : "flat";
    const minGuests = num(s?.minGuests, 1, 100000) ?? 1;
    return [
      {
        name,
        description: str(s?.description, 800),
        mode,
        payout: mode === "quote" ? 0 : num(s?.payout, 0, 1e6) ?? 0,
        includedHours: num(s?.includedHours, 0, 48) ?? 0,
        minHours: num(s?.minHours, 0, 48) ?? 1,
        extraHourPayout: num(s?.extraHourPayout, 0, 1e5) ?? 0,
        minGuests,
        maxGuests: Math.max(minGuests, num(s?.maxGuests, 1, 100000) ?? 1000)
      } as IVendorService
    ];
  });
};

export const cleanRates = (raw: any): IVendorRates => ({
  services: cleanServices(raw?.services),
  standardOptIn: raw?.standardOptIn === true || raw?.standardOptIn === "true"
});

export const ratesAreEmpty = (r: IVendorRates) => !r.standardOptIn && r.services.every((s) => s.mode !== "quote" && !s.payout);

export const uploadImage = async (dataUrl: unknown, folder: string, width = 1600): Promise<string | null> => {
  if (typeof dataUrl !== "string") return null;
  if (/^https:\/\/res\.cloudinary\.com\//.test(dataUrl)) return dataUrl; // already uploaded
  if (!dataUrl.startsWith("data:image/")) return null;
  const result = await cloudinary.uploader.upload(dataUrl, {
    folder: `tropica_vendors/${folder}`,
    resource_type: "image",
    transformation: [{ width, crop: "limit" }, { quality: "auto:good" }, { fetch_format: "auto" }]
  });
  return result.secure_url;
};

export const cleanVideoLinks = (raw: unknown): string[] =>
  Array.isArray(raw) ? raw.map((x) => str(x, 400)).filter((u) => /^https?:\/\//i.test(u)).slice(0, 8) : [];

/** What customers see. Never includes payouts, markup or contact details. */
export const toPublicVendor = (v: IVendor, category: IVendorCategory, ev?: { guests: number; hours: number }) => {
  const options = ev ? optionsFor(v, category, ev) : [];
  const cardFields = (category.profileFields || [])
    .filter((f) => f.showOnCard && v.details?.[f.key] != null && v.details?.[f.key] !== "")
    .map((f) => ({ key: f.key, label: f.label, value: v.details[f.key] }));
  const fromOptions = optionsFor(v, category, { guests: Math.max(1, v.minGuests || 1), hours: 5 }).filter((o) => !o.needsQuote);
  return {
    _id: v._id,
    slug: v.slug,
    businessName: v.businessName,
    category: { _id: category._id, name: category.name, slug: category.slug, icon: category.icon },
    bio: v.bio,
    yearsExperience: v.yearsExperience,
    instagram: v.instagram,
    website: v.website,
    details: v.details || {},
    cardFields,
    fields: (category.profileFields || []).map((f) => ({ key: f.key, label: f.label, type: f.type })),
    photoUrl: v.photoUrl,
    coverUrl: v.coverUrl,
    photos: v.photos || [],
    videoLinks: v.videoLinks || [],
    baseCity: v.baseCity,
    serviceArea: v.serviceArea,
    minGuests: v.minGuests,
    maxGuests: v.maxGuests,
    ratingAvg: v.ratingAvg,
    ratingCount: v.ratingCount,
    fromPrice: fromOptions.length ? Math.min(...fromOptions.map((o) => o.customerPrice)) : null,
    options: options.map(({ vendorPayout: _p, commission: _c, ...o }) => o)
  };
};

/** The vendor's own view of a booking — contact details only once paid. */
export const toVendorBooking = (b: IVendorBooking) => {
  const paid = ["deposit_paid", "paid", "completed"].includes(b.status);
  return {
    _id: b._id,
    bookingNumber: b.bookingNumber,
    status: b.status,
    categoryName: b.categoryName,
    optionName: b.optionName,
    optionMode: b.optionMode,
    needsQuote: b.needsQuote,
    date: b.date,
    startTime: b.startTime,
    endTime: b.endTime,
    hours: b.hours,
    guests: b.guests,
    occasion: b.occasion,
    notes: b.notes,
    venueName: b.venueName,
    eventAddress: b.eventAddress,
    customerName: b.customerName,
    customerEmail: paid ? b.customerEmail : undefined,
    customerPhone: paid ? b.customerPhone : undefined,
    vendorPayout: b.vendorPayout,
    respondByAt: b.respondByAt,
    respondedAt: b.respondedAt,
    vendorMessage: b.vendorMessage,
    declineReason: b.declineReason,
    cancelReason: b.cancelReason,
    payout: b.payout,
    createdAt: b.createdAt
  };
};

/** The customer's view of a booking — never shows the vendor's payout or Tropica's cut. */
export const toCustomerBooking = (b: IVendorBooking) => ({
  _id: b._id,
  bookingNumber: b.bookingNumber,
  status: b.status,
  vendor: b.vendor,
  vendorName: b.vendorName,
  categoryName: b.categoryName,
  categorySlug: b.categorySlug,
  optionName: b.optionName,
  needsQuote: b.needsQuote,
  date: b.date,
  startTime: b.startTime,
  endTime: b.endTime,
  hours: b.hours,
  guests: b.guests,
  venueName: b.venueName,
  customerPrice: b.customerPrice,
  depositAmount: b.depositAmount,
  amountPaid: b.amountPaid,
  remainingAmount: b.remainingAmount,
  vendorMessage: b.vendorMessage,
  declineReason: b.declineReason,
  cancelReason: b.cancelReason,
  respondByAt: b.respondByAt,
  createdAt: b.createdAt
});
