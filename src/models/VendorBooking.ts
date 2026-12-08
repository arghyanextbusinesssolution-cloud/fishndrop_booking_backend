import { Document, Schema, Types, model } from "mongoose";

/**
 * A customer's booking of one vendor (DJ, chef, …) for one event.
 *
 * requested → (vendor accepts) accepted → deposit_paid | paid → completed
 *          ↘ declined / expired / cancelled
 *
 * Prices are a snapshot taken when the request is made (or when the vendor quotes),
 * so later rate changes never alter an existing booking.
 */

export type VendorBookingStatus = "requested" | "accepted" | "deposit_paid" | "paid" | "completed" | "declined" | "expired" | "cancelled";

/** Statuses that hold the vendor's time. */
export const ACTIVE_VENDOR_BOOKING_STATUSES: VendorBookingStatus[] = ["accepted", "deposit_paid", "paid"];

export interface IVendorPayment {
  amount: number;
  paymentType: "deposit" | "full" | "balance";
  status: "succeeded" | "refunded";
  transactionId: string;
  paidAt: Date;
}

export interface IVendorBooking extends Document {
  bookingNumber: string;
  user: Types.ObjectId;
  vendor: Types.ObjectId;
  vendorName: string;
  category: Types.ObjectId;
  categorySlug: string;
  categoryName: string;

  /** The venue booking this service belongs to (Tropica Booking or partner MarketplaceBooking). */
  linkedBooking?: Types.ObjectId;
  linkedMarketplaceBooking?: Types.ObjectId;
  venueName?: string;
  eventAddress?: string;

  date: string;
  startTime?: string;
  endTime?: string;
  startMin?: number;
  endMin?: number;
  hours: number;
  guests: number;
  occasion?: string;
  notes?: string;

  optionKey: string;
  optionName: string;
  optionMode: "flat" | "hourly" | "per_guest" | "quote";
  isStandard: boolean;
  needsQuote: boolean;

  customerName: string;
  customerEmail?: string;
  customerPhone?: string;

  customerPrice: number;
  vendorPayout: number;
  commission: number;
  markupPct: number;
  depositPct: number;
  depositAmount: number;
  amountPaid: number;
  remainingAmount: number;
  payments: IVendorPayment[];
  stripePaymentIntentId?: string;

  status: VendorBookingStatus;
  respondByAt?: Date;
  respondedAt?: Date;
  respondedByRole?: "vendor" | "staff";
  vendorMessage?: string;
  declineReason?: string;
  cancelReason?: string;
  confirmedAt?: Date;

  payout: { status: "pending" | "paid"; paidAt?: Date; reference?: string; paidBy?: Types.ObjectId };
  createdAt: Date;
  updatedAt: Date;
}

const paymentSchema = new Schema<IVendorPayment>(
  {
    amount: { type: Number, required: true },
    paymentType: { type: String, enum: ["deposit", "full", "balance"], required: true },
    status: { type: String, enum: ["succeeded", "refunded"], default: "succeeded" },
    transactionId: { type: String, required: true },
    paidAt: { type: Date, default: Date.now }
  },
  { _id: false }
);

const vendorBookingSchema = new Schema<IVendorBooking>(
  {
    bookingNumber: { type: String, required: true, unique: true },
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    vendor: { type: Schema.Types.ObjectId, ref: "Vendor", required: true, index: true },
    vendorName: { type: String, required: true },
    category: { type: Schema.Types.ObjectId, ref: "VendorCategory", required: true },
    categorySlug: { type: String, required: true },
    categoryName: { type: String, required: true },

    linkedBooking: { type: Schema.Types.ObjectId, ref: "Booking", index: true },
    linkedMarketplaceBooking: { type: Schema.Types.ObjectId, ref: "MarketplaceBooking", index: true },
    venueName: { type: String, trim: true },
    eventAddress: { type: String, trim: true, maxlength: 300 },

    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/, index: true },
    startTime: { type: String },
    endTime: { type: String },
    startMin: { type: Number },
    endMin: { type: Number },
    hours: { type: Number, default: 5, min: 0 },
    guests: { type: Number, default: 1, min: 1 },
    occasion: { type: String, trim: true, maxlength: 100 },
    notes: { type: String, trim: true, maxlength: 2000 },

    optionKey: { type: String, required: true },
    optionName: { type: String, required: true },
    optionMode: { type: String, enum: ["flat", "hourly", "per_guest", "quote"], required: true },
    isStandard: { type: Boolean, default: false },
    needsQuote: { type: Boolean, default: false },

    customerName: { type: String, required: true, trim: true },
    customerEmail: { type: String, trim: true, lowercase: true },
    customerPhone: { type: String, trim: true },

    customerPrice: { type: Number, default: 0, min: 0 },
    vendorPayout: { type: Number, default: 0, min: 0 },
    commission: { type: Number, default: 0 },
    markupPct: { type: Number, default: 0 },
    depositPct: { type: Number, default: 100 },
    depositAmount: { type: Number, default: 0 },
    amountPaid: { type: Number, default: 0 },
    remainingAmount: { type: Number, default: 0 },
    payments: [paymentSchema],
    stripePaymentIntentId: { type: String },

    status: {
      type: String,
      enum: ["requested", "accepted", "deposit_paid", "paid", "completed", "declined", "expired", "cancelled"],
      default: "requested",
      index: true
    },
    respondByAt: { type: Date },
    respondedAt: { type: Date },
    respondedByRole: { type: String, enum: ["vendor", "staff"] },
    vendorMessage: { type: String, trim: true, maxlength: 1000 },
    declineReason: { type: String, trim: true, maxlength: 500 },
    cancelReason: { type: String, trim: true, maxlength: 500 },
    confirmedAt: { type: Date },

    payout: {
      status: { type: String, enum: ["pending", "paid"], default: "pending" },
      paidAt: { type: Date },
      reference: { type: String, trim: true },
      paidBy: { type: Schema.Types.ObjectId, ref: "User" }
    }
  },
  { timestamps: true }
);

vendorBookingSchema.index({ vendor: 1, date: 1, status: 1 });

const VendorBooking = model<IVendorBooking>("VendorBooking", vendorBookingSchema);
export default VendorBooking;
