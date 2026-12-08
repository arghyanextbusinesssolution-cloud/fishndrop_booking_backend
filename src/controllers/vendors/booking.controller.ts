import { NextFunction, Request, Response } from "express";
import Booking from "../../models/Booking";
import MarketplaceBooking from "../../models/MarketplaceBooking";
import User from "../../models/User";
import Vendor from "../../models/Vendor";
import VendorCategory from "../../models/VendorCategory";
import VendorBooking from "../../models/VendorBooking";
import logger from "../../config/logger";
import { depositFor, markupFor, optionsFor } from "../../services/vendors/pricing.service";
import {
  VendorError,
  createVendorPaymentIntent,
  isVendorFree,
  newVendorBookingNumber,
  verifyVendorPayment
} from "../../services/vendors/booking.service";
import { notifyVendorRequest } from "../../services/vendors/notifications.service";
import { errMsg, isYmd, minToHHMM, num, str, toCustomerBooking, toMin } from "./shared";

/** Customer side: request vendors for an event, see them, pay once the vendor accepts. */

const sendErr = (res: Response, err: unknown, next: NextFunction) => {
  if (err instanceof VendorError) return void errMsg(res, err.status, err.message);
  next(err);
};

/**
 * POST /api/vendors/requests
 * { selections: [{ vendorId, optionKey }], event: { date, startTime?, hours, guests, occasion?, notes?,
 *   venueName?, eventAddress?, linkedBookingId?, linkedMarketplaceBookingId? } }
 * Prices are recomputed on the server from the vendor's live rates.
 */
export const createRequests = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const userId = req.user!._id;
    const ev = req.body?.event || {};
    const selections: Array<{ vendorId: string; optionKey: string }> = Array.isArray(req.body?.selections) ? req.body.selections.slice(0, 10) : [];
    if (!selections.length) return void errMsg(res, 400, "Please choose at least one vendor");
    if (!isYmd(ev.date)) return void errMsg(res, 400, "Please choose the event date");
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    if (ev.date < today) return void errMsg(res, 400, "The event date is in the past");
    const guests = num(ev.guests, 1, 10000) ?? 1;
    const hours = num(ev.hours, 1, 24) ?? 5;
    const startMin = toMin(str(ev.startTime, 5));
    const endMin = startMin != null ? startMin + Math.round(hours * 60) : undefined;

    // Link to the customer's own venue booking (if any)
    let linkedBooking: any;
    let linkedMarketplaceBooking: any;
    let venueName = str(ev.venueName, 120) || undefined;
    if (ev.linkedBookingId) {
      const bk = await Booking.findOne({ _id: ev.linkedBookingId, user: userId }).select("_id").lean();
      if (bk) {
        linkedBooking = bk._id;
        venueName = venueName || "Tropica NYC";
      }
    }
    if (ev.linkedMarketplaceBookingId) {
      const mb = await MarketplaceBooking.findOne({ _id: ev.linkedMarketplaceBookingId, user: userId }).select("_id venueName").lean();
      if (mb) {
        linkedMarketplaceBooking = mb._id;
        venueName = venueName || mb.venueName;
      }
    }

    const user = await User.findById(userId).select("name email phone").lean();
    const customerName = str(ev.customerName, 100) || user?.name || "Customer";
    const customerEmail = (user?.email && !user.email.startsWith("guest_") ? user.email : str(ev.customerEmail, 200)) || user?.email;
    const customerPhone = user?.phone || str(ev.customerPhone, 30);

    const created = [];
    const problems: string[] = [];
    for (const sel of selections) {
      const vendor = await Vendor.findOne({ _id: sel.vendorId, status: "active" });
      if (!vendor) {
        problems.push("A selected vendor is no longer available.");
        continue;
      }
      const category = await VendorCategory.findById(vendor.category);
      if (!category) continue;
      const option = optionsFor(vendor, category, { guests, hours }).find((o) => o.key === sel.optionKey);
      if (!option) {
        problems.push(`${vendor.businessName}: that package isn't available for ${guests} guests.`);
        continue;
      }
      if (!(await isVendorFree(vendor, ev.date, startMin, endMin))) {
        problems.push(`${vendor.businessName} is already booked on ${ev.date}.`);
        continue;
      }
      // Don't create a duplicate open request for the same vendor + date
      const dup = await VendorBooking.exists({ user: userId, vendor: vendor._id, date: ev.date, status: { $in: ["requested", "accepted", "deposit_paid", "paid"] } });
      if (dup) {
        problems.push(`You already have a request with ${vendor.businessName} for ${ev.date}.`);
        continue;
      }

      const dep = depositFor(option.customerPrice, category.depositPct);
      const b = await VendorBooking.create({
        bookingNumber: newVendorBookingNumber(),
        user: userId,
        vendor: vendor._id,
        vendorName: vendor.businessName,
        category: category._id,
        categorySlug: category.slug,
        categoryName: category.name,
        linkedBooking,
        linkedMarketplaceBooking,
        venueName,
        eventAddress: str(ev.eventAddress, 300) || undefined,
        date: ev.date,
        startTime: startMin != null ? minToHHMM(startMin) : undefined,
        endTime: endMin != null ? minToHHMM(endMin) : undefined,
        startMin,
        endMin,
        hours: option.hours || hours,
        guests,
        occasion: str(ev.occasion, 100) || undefined,
        notes: str(ev.notes, 2000) || undefined,
        optionKey: option.key,
        optionName: option.name,
        optionMode: option.mode,
        isStandard: option.isStandard,
        needsQuote: option.needsQuote,
        customerName,
        customerEmail,
        customerPhone,
        customerPrice: option.customerPrice,
        vendorPayout: option.vendorPayout,
        commission: option.commission,
        markupPct: option.isStandard ? 0 : markupFor(vendor, category),
        depositPct: dep.depositPct,
        depositAmount: dep.depositAmount,
        remainingAmount: option.customerPrice,
        respondByAt: new Date(Date.now() + (category.responseHours || 24) * 3600 * 1000),
        status: "requested"
      });
      notifyVendorRequest(b, vendor);
      created.push(b);
    }

    if (!created.length) return void errMsg(res, 409, problems[0] || "Couldn't send your request");
    logger.info(`[VENDORS] ${created.length} request(s) created by ${userId}`);
    res.status(201).json({
      success: true,
      message: created.length === 1 ? "Request sent to the vendor." : `${created.length} requests sent.`,
      requests: created.map(toCustomerBooking),
      problems
    });
  } catch (error) {
    next(error);
  }
};

/** GET /api/vendors/requests/my */
export const myRequests = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const rows = await VendorBooking.find({ user: req.user!._id }).sort({ date: -1, createdAt: -1 }).limit(200);
    const vendors = await Vendor.find({ _id: { $in: rows.map((r) => r.vendor) } }).select("slug photoUrl").lean();
    const byId = new Map(vendors.map((v) => [String(v._id), v]));
    res.status(200).json({
      success: true,
      requests: rows.map((r) => ({ ...toCustomerBooking(r), vendorSlug: byId.get(String(r.vendor))?.slug, vendorPhoto: byId.get(String(r.vendor))?.photoUrl }))
    });
  } catch (error) {
    next(error);
  }
};

const mine = (req: Request) => VendorBooking.findOne({ _id: req.params.id, user: req.user!._id });

/** POST /api/vendors/requests/:id/pay */
export const payRequest = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const b = await mine(req);
    if (!b) return void errMsg(res, 404, "Booking not found");
    const intent = await createVendorPaymentIntent(b);
    res.status(200).json({ success: true, ...intent });
  } catch (error) {
    sendErr(res, error, next);
  }
};

/** POST /api/vendors/requests/:id/verify-payment { paymentIntentId } */
export const verifyPayment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const b = await mine(req);
    if (!b) return void errMsg(res, 404, "Booking not found");
    const id = str(req.body?.paymentIntentId, 100);
    if (!id) return void errMsg(res, 400, "Missing payment id");
    const result = await verifyVendorPayment(b, id);
    res.status(200).json({ success: true, status: result.status, booking: toCustomerBooking(result.booking) });
  } catch (error) {
    sendErr(res, error, next);
  }
};

/** POST /api/vendors/requests/:id/cancel — only before payment. */
export const cancelRequest = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const b = await mine(req);
    if (!b) return void errMsg(res, 404, "Booking not found");
    if (!["requested", "accepted"].includes(b.status)) {
      return void errMsg(res, 409, "Paid bookings can't be cancelled online — please contact Tropica.");
    }
    b.status = "cancelled";
    b.cancelReason = "Cancelled by the customer";
    await b.save();
    res.status(200).json({ success: true, message: "Request cancelled", booking: toCustomerBooking(b) });
  } catch (error) {
    next(error);
  }
};
