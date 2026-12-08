import crypto from "crypto";
import Vendor, { IVendor } from "../../models/Vendor";
import VendorBooking, { ACTIVE_VENDOR_BOOKING_STATUSES, IVendorBooking } from "../../models/VendorBooking";
import logger from "../../config/logger";
import { getStripe } from "../../utils/stripe.utils";
import { round2 } from "../marketplace/pricing.service";
import { notifyVendorBookingPaid } from "./notifications.service";

/**
 * Vendor availability + payments.
 * Phase 1: Tropica collects the full payment on its own Stripe account and pays the vendor
 * after the event (tracked in VendorBooking.payout). Stripe Connect transfers come in phase 2.
 */

export class VendorError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const newVendorBookingNumber = () => `VND-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

const dayOf = (ymd: string) => new Date(`${ymd}T12:00:00Z`).getUTCDay();

/** Is the vendor free on this date (and time range, when given)? */
export const isVendorFree = async (
  vendor: Pick<IVendor, "_id" | "availableDays" | "blockedDates">,
  date: string,
  startMin?: number,
  endMin?: number,
  ignoreBookingId?: string
): Promise<boolean> => {
  if (vendor.availableDays?.length && !vendor.availableDays.includes(dayOf(date))) return false;
  if ((vendor.blockedDates || []).includes(date)) return false;
  const q: Record<string, unknown> = { vendor: vendor._id, date, status: { $in: ACTIVE_VENDOR_BOOKING_STATUSES } };
  if (ignoreBookingId) q._id = { $ne: ignoreBookingId };
  const taken = await VendorBooking.find(q).select("startMin endMin").lean();
  if (!taken.length) return true;
  // Without times we treat the day as one gig.
  if (startMin == null || endMin == null) return false;
  return !taken.some((t) => t.startMin == null || t.endMin == null || (t.startMin < endMin && t.endMin > startMin));
};

/** Vendor ids (of the given set) that are busy on a date. */
export const busyVendorIds = async (date: string): Promise<Set<string>> => {
  const rows = await VendorBooking.find({ date, status: { $in: ACTIVE_VENDOR_BOOKING_STATUSES } }).select("vendor").lean();
  return new Set(rows.map((r) => String(r.vendor)));
};

export const amountDue = (b: IVendorBooking): { amount: number; kind: "deposit" | "full" | "balance" } => {
  if (b.status === "accepted") {
    const full = b.depositAmount >= b.customerPrice - 0.005;
    return { amount: round2(full ? b.customerPrice : b.depositAmount), kind: full ? "full" : "deposit" };
  }
  if (b.status === "deposit_paid" && b.remainingAmount > 0) return { amount: round2(b.remainingAmount), kind: "balance" };
  if (b.status === "requested") throw new VendorError(409, b.needsQuote ? "The vendor hasn't sent a quote yet." : "The vendor hasn't accepted yet.");
  if (b.status === "paid") throw new VendorError(409, "This booking is already paid in full.");
  throw new VendorError(409, `This booking can't be paid (${b.status.replace(/_/g, " ")}).`);
};

export const createVendorPaymentIntent = async (b: IVendorBooking) => {
  const stripe = getStripe();
  if (!stripe) throw new VendorError(503, "Online payment isn't configured on the server yet.");
  const { amount, kind } = amountDue(b);
  if (amount < 0.5) throw new VendorError(400, "Nothing to pay right now.");

  if (kind !== "balance") {
    const vendor = await Vendor.findById(b.vendor);
    if (!vendor) throw new VendorError(404, "Vendor not found");
    // "accepted" already counts as busy, so ignore this booking itself.
    if (!(await isVendorFree(vendor, b.date, b.startMin, b.endMin, String(b._id)))) {
      throw new VendorError(409, "Sorry — this vendor was just booked for that time. Please choose another vendor.");
    }
  }

  const cents = Math.round(amount * 100);
  if (b.stripePaymentIntentId) {
    try {
      const existing = await stripe.paymentIntents.retrieve(b.stripePaymentIntentId);
      if (
        existing.metadata?.paymentKind === kind &&
        existing.amount === cents &&
        ["requires_payment_method", "requires_confirmation", "requires_action"].includes(existing.status)
      ) {
        return { clientSecret: existing.client_secret!, amount, kind, paymentIntentId: existing.id };
      }
    } catch {
      /* stale id */
    }
  }

  const intent = await stripe.paymentIntents.create(
    {
      amount: cents,
      currency: "usd",
      automatic_payment_methods: { enabled: true },
      receipt_email: b.customerEmail,
      description: `${b.categoryName}: ${b.vendorName} — ${b.date} — ${b.bookingNumber} (${kind})`,
      metadata: { type: "vendor_booking", bookingId: String(b._id), bookingNumber: b.bookingNumber, paymentKind: kind, vendorId: String(b.vendor) }
    },
    { idempotencyKey: `vnd-${b._id}-${kind}-${cents}-${(b.payments || []).length}` }
  );
  b.stripePaymentIntentId = intent.id;
  await b.save();
  return { clientSecret: intent.client_secret!, amount, kind, paymentIntentId: intent.id };
};

/** Record a succeeded PaymentIntent (idempotent; called by the browser and by the webhook). */
export const fulfillVendorPayment = async (intent: any): Promise<IVendorBooking | null> => {
  if (intent?.metadata?.type !== "vendor_booking" || intent.status !== "succeeded") return null;
  const id = intent.metadata.bookingId;
  const kind = intent.metadata.paymentKind as "deposit" | "full" | "balance";
  const paid = round2((intent.amount_received ?? intent.amount) / 100);

  const b = await VendorBooking.findOneAndUpdate(
    { _id: id, "payments.transactionId": { $ne: intent.id } },
    {
      $push: { payments: { amount: paid, paymentType: kind, status: "succeeded", transactionId: intent.id, paidAt: new Date() } },
      $inc: { amountPaid: paid }
    },
    { new: true }
  );
  if (!b) return VendorBooking.findById(id);

  b.remainingAmount = round2(Math.max(0, b.customerPrice - b.amountPaid));
  b.status = b.remainingAmount <= 0.005 ? "paid" : "deposit_paid";
  if (kind !== "balance") b.confirmedAt = new Date();
  await b.save();
  logger.info(`[VENDORS] ${b.bookingNumber} paid ${paid} (${kind}) → ${b.status}`);

  const vendor = await Vendor.findById(b.vendor);
  if (vendor) notifyVendorBookingPaid(b, vendor);
  return b;
};

export const verifyVendorPayment = async (b: IVendorBooking, paymentIntentId: string) => {
  const stripe = getStripe();
  if (!stripe) throw new VendorError(503, "Online payment isn't configured on the server yet.");
  const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
  if (intent.metadata?.bookingId !== String(b._id)) throw new VendorError(400, "This payment doesn't belong to this booking.");
  if (intent.status === "processing") return { status: "processing" as const, booking: b };
  if (intent.status !== "succeeded") throw new VendorError(402, "The payment hasn't gone through yet.");
  const updated = await fulfillVendorPayment(intent);
  return { status: "succeeded" as const, booking: updated || b };
};

/** Cron: expire unanswered requests, mark past paid bookings completed. */
export const runVendorHousekeeping = async () => {
  const now = new Date();
  const expired = await VendorBooking.updateMany(
    { status: "requested", respondByAt: { $lt: now } },
    { $set: { status: "expired", declineReason: "The vendor didn't respond in time." } }
  );
  const today = now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const done = await VendorBooking.updateMany({ status: { $in: ["paid", "deposit_paid"] }, date: { $lt: today } }, { $set: { status: "completed" } });
  // Accepted but never paid by the event date → expired.
  const unpaid = await VendorBooking.updateMany({ status: "accepted", date: { $lt: today } }, { $set: { status: "expired", cancelReason: "Not paid before the event." } });
  if (expired.modifiedCount || done.modifiedCount || unpaid.modifiedCount) {
    logger.info(`[VENDORS] housekeeping: ${expired.modifiedCount} expired, ${done.modifiedCount} completed, ${unpaid.modifiedCount} unpaid expired`);
  }
};
