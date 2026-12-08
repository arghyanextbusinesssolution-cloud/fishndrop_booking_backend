import { Document, Schema, model } from "mongoose";

/**
 * Vendor marketplace categories (DJ, Private Chef, Photographer, Videographer, …).
 * Admin-managed: the profile questions, the standard Tropica packages and the
 * markup / deposit rules all live here, so new categories need no code.
 */

export type ProfileFieldType = "text" | "textarea" | "select" | "multiselect" | "number" | "boolean";

export interface IProfileField {
  key: string;
  label: string;
  type: ProfileFieldType;
  options?: string[];
  required?: boolean;
  /** Shown on the vendor card in the add-on popup / browse page. */
  showOnCard?: boolean;
  placeholder?: string;
  help?: string;
}

/**
 * A Tropica "standard" package for the category (e.g. DJ $300 for 5h up to 50 guests).
 * Vendors who opt in are listed with these exact prices; admin sets both sides of the split.
 */
export interface IStandardPackage {
  _id?: any;
  name: string;
  description?: string;
  minGuests: number;
  maxGuests: number;
  mode: "flat" | "hourly";
  /** flat: hours covered by the price; hourly: default hours shown in quotes. */
  hours: number;
  minHours: number;
  customerPrice: number; // flat price, or per hour
  vendorPayout: number; // flat payout, or per hour
  extraHourCustomer: number;
  extraHourVendor: number;
}

export interface IVendorCategory extends Document {
  name: string;
  slug: string;
  icon: string;
  tagline?: string;
  active: boolean;
  sortOrder: number;
  /** Tropica markup added on top of a vendor's own rate (percent). */
  markupPct: number;
  /** Percent of the customer price paid up front (100 = pay in full). */
  depositPct: number;
  /** Hours a vendor has to answer a booking request before it expires. */
  responseHours: number;
  profileFields: IProfileField[];
  standardPackages: IStandardPackage[];
  createdAt: Date;
  updatedAt: Date;
}

const profileFieldSchema = new Schema<IProfileField>(
  {
    key: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    type: { type: String, enum: ["text", "textarea", "select", "multiselect", "number", "boolean"], default: "text" },
    options: [{ type: String, trim: true }],
    required: { type: Boolean, default: false },
    showOnCard: { type: Boolean, default: false },
    placeholder: { type: String, trim: true },
    help: { type: String, trim: true }
  },
  { _id: false }
);

const standardPackageSchema = new Schema<IStandardPackage>({
  name: { type: String, required: true, trim: true },
  description: { type: String, trim: true },
  minGuests: { type: Number, default: 1, min: 1 },
  maxGuests: { type: Number, default: 1000, min: 1 },
  mode: { type: String, enum: ["flat", "hourly"], default: "flat" },
  hours: { type: Number, default: 5, min: 1 },
  minHours: { type: Number, default: 1, min: 1 },
  customerPrice: { type: Number, required: true, min: 0 },
  vendorPayout: { type: Number, required: true, min: 0 },
  extraHourCustomer: { type: Number, default: 0, min: 0 },
  extraHourVendor: { type: Number, default: 0, min: 0 }
});

const vendorCategorySchema = new Schema<IVendorCategory>(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    icon: { type: String, default: "sparkles" },
    tagline: { type: String, trim: true },
    active: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 0 },
    markupPct: { type: Number, default: 25, min: 0, max: 300 },
    depositPct: { type: Number, default: 100, min: 1, max: 100 },
    responseHours: { type: Number, default: 24, min: 1, max: 168 },
    profileFields: [profileFieldSchema],
    standardPackages: [standardPackageSchema]
  },
  { timestamps: true }
);

const VendorCategory = model<IVendorCategory>("VendorCategory", vendorCategorySchema);
export default VendorCategory;
