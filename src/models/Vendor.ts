import { Document, Schema, Types, model } from "mongoose";

/**
 * An event professional (DJ, chef, photographer, videographer…) selling through Tropica.
 *
 * Lifecycle: the vendor signs up on the website → status "pending" (hidden) → admin calls them
 * and clicks Activate → "active" (public). Rates the vendor edits later go to `pendingRates`
 * and only replace the live `services` once admin approves them.
 */

export type VendorStatus = "pending" | "info_requested" | "active" | "rejected" | "paused";

export interface IVendorService {
  _id?: Types.ObjectId;
  name: string;
  description?: string;
  /** flat = one price; hourly = per hour; per_guest = per head; quote = priced per request. */
  mode: "flat" | "hourly" | "per_guest" | "quote";
  /** What the VENDOR earns (flat amount, per hour or per guest). Tropica's markup is added on top. */
  payout: number;
  includedHours: number;
  minHours: number;
  extraHourPayout: number;
  minGuests: number;
  maxGuests: number;
}

export interface IVendorRates {
  services: IVendorService[];
  /** Vendor also offers the category's Tropica standard packages (e.g. DJ $300 / 5h). */
  standardOptIn: boolean;
}

export interface IVendorNote {
  by?: Types.ObjectId;
  byName?: string;
  kind: "call" | "note" | "activated" | "rejected" | "info_requested" | "rates_approved" | "rates_rejected" | "paused" | "resumed";
  text?: string;
  at: Date;
}

export interface IVendor extends Document {
  user: Types.ObjectId;
  category: Types.ObjectId;
  categorySlug: string;
  businessName: string;
  slug: string;
  contactName: string;
  email: string;
  phone: string;
  bio?: string;
  yearsExperience?: number;
  instagram?: string;
  website?: string;
  /** Answers to the category's profileFields (cuisine specialty, music genres, …). */
  details: Record<string, unknown>;

  photoUrl?: string;
  coverUrl?: string;
  photos: string[];
  videoLinks: string[];

  baseCity?: string;
  serviceArea?: string;
  travelsUpToMiles?: number;

  minGuests: number;
  maxGuests: number;

  /** Live, approved rates (what customers see). */
  rates: IVendorRates;
  /** Waiting for admin approval (new application or a rate change). */
  pendingRates?: IVendorRates & { submittedAt: Date; note?: string };
  /** Admin override of the category markup for this vendor. */
  markupPctOverride?: number;

  availableDays: number[]; // 0=Sun … 6=Sat
  blockedDates: string[]; // YYYY-MM-DD
  leadTimeDays: number;

  status: VendorStatus;
  statusReason?: string;
  activatedAt?: Date;
  activatedBy?: Types.ObjectId;
  adminNotes: IVendorNote[];
  agreedToTermsAt?: Date;

  ratingAvg: number;
  ratingCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export const vendorServiceSchema = new Schema<IVendorService>({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  description: { type: String, trim: true, maxlength: 800 },
  mode: { type: String, enum: ["flat", "hourly", "per_guest", "quote"], default: "flat" },
  payout: { type: Number, default: 0, min: 0 },
  includedHours: { type: Number, default: 0, min: 0 },
  minHours: { type: Number, default: 1, min: 0 },
  extraHourPayout: { type: Number, default: 0, min: 0 },
  minGuests: { type: Number, default: 1, min: 1 },
  maxGuests: { type: Number, default: 1000, min: 1 }
});

const ratesSchema = new Schema(
  {
    services: [vendorServiceSchema],
    standardOptIn: { type: Boolean, default: false }
  },
  { _id: false }
);

const pendingRatesSchema = new Schema(
  {
    services: [vendorServiceSchema],
    standardOptIn: { type: Boolean, default: false },
    submittedAt: { type: Date, default: Date.now },
    note: { type: String, trim: true, maxlength: 500 }
  },
  { _id: false }
);

const noteSchema = new Schema<IVendorNote>(
  {
    by: { type: Schema.Types.ObjectId, ref: "User" },
    byName: { type: String, trim: true },
    kind: { type: String, default: "note" },
    text: { type: String, trim: true, maxlength: 2000 },
    at: { type: Date, default: Date.now }
  },
  { _id: true }
);

const vendorSchema = new Schema<IVendor>(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    category: { type: Schema.Types.ObjectId, ref: "VendorCategory", required: true, index: true },
    categorySlug: { type: String, required: true, index: true },
    businessName: { type: String, required: true, trim: true, maxlength: 120 },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    contactName: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, lowercase: true, trim: true },
    phone: { type: String, required: true, trim: true },
    bio: { type: String, trim: true, maxlength: 3000 },
    yearsExperience: { type: Number, min: 0, max: 80 },
    instagram: { type: String, trim: true, maxlength: 200 },
    website: { type: String, trim: true, maxlength: 300 },
    details: { type: Schema.Types.Mixed, default: {} },

    photoUrl: { type: String, trim: true },
    coverUrl: { type: String, trim: true },
    photos: [{ type: String, trim: true }],
    videoLinks: [{ type: String, trim: true }],

    baseCity: { type: String, trim: true, maxlength: 120 },
    serviceArea: { type: String, trim: true, maxlength: 300 },
    travelsUpToMiles: { type: Number, min: 0, max: 1000 },

    minGuests: { type: Number, default: 1, min: 1 },
    maxGuests: { type: Number, default: 500, min: 1 },

    rates: { type: ratesSchema, default: () => ({ services: [], standardOptIn: false }) },
    pendingRates: { type: pendingRatesSchema, default: undefined },
    markupPctOverride: { type: Number, min: 0, max: 300 },

    availableDays: { type: [Number], default: [0, 1, 2, 3, 4, 5, 6] },
    blockedDates: [{ type: String, match: /^\d{4}-\d{2}-\d{2}$/ }],
    leadTimeDays: { type: Number, default: 2, min: 0, max: 90 },

    status: { type: String, enum: ["pending", "info_requested", "active", "rejected", "paused"], default: "pending", index: true },
    statusReason: { type: String, trim: true, maxlength: 1000 },
    activatedAt: { type: Date },
    activatedBy: { type: Schema.Types.ObjectId, ref: "User" },
    adminNotes: [noteSchema],
    agreedToTermsAt: { type: Date },

    ratingAvg: { type: Number, default: 0 },
    ratingCount: { type: Number, default: 0 }
  },
  { timestamps: true }
);

const Vendor = model<IVendor>("Vendor", vendorSchema);
export default Vendor;
