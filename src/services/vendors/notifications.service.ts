import type { IVendor } from "../../models/Vendor";
import type { IVendorBooking } from "../../models/VendorBooking";
import { escape, layout, money, send, staffInbox } from "../marketplace/notifications.service";
import { sendSms } from "../../utils/sms.utils";
import { getFrontendBaseUrl } from "../../utils/siteUrl";

/**
 * Vendor marketplace notifications (email + SMS). All fire-and-forget.
 * Admin alerts go to VENDOR_ADMIN_EMAIL / VENDOR_ADMIN_PHONE (falling back to the marketplace inbox).
 */

const brand = { name: "Event Services" };
const adminEmail = () => process.env.VENDOR_ADMIN_EMAIL || staffInbox();
const adminPhone = () => process.env.VENDOR_ADMIN_PHONE || process.env.ADMIN_ALERT_PHONE;
const base = () => getFrontendBaseUrl();

const eventTable = (b: IVendorBooking) => `
  <table style="width:100%;border-collapse:collapse;margin:12px 0;font-size:14px">
    <tr><td style="padding:4px 0;color:#777">Request</td><td style="text-align:right">${escape(b.bookingNumber)}</td></tr>
    <tr><td style="padding:4px 0;color:#777">Service</td><td style="text-align:right">${escape(b.categoryName)} · ${escape(b.optionName)}</td></tr>
    <tr><td style="padding:4px 0;color:#777">Date</td><td style="text-align:right">${escape(b.date)}${b.startTime ? ` · ${escape(b.startTime)}${b.endTime ? `–${escape(b.endTime)}` : ""}` : ""}</td></tr>
    <tr><td style="padding:4px 0;color:#777">Guests</td><td style="text-align:right">${b.guests}</td></tr>
    ${b.venueName ? `<tr><td style="padding:4px 0;color:#777">Venue</td><td style="text-align:right">${escape(b.venueName)}</td></tr>` : ""}
    ${b.occasion ? `<tr><td style="padding:4px 0;color:#777">Occasion</td><td style="text-align:right">${escape(b.occasion)}</td></tr>` : ""}
  </table>`;

/* ─── Onboarding ─────────────────────────────────────────────────────── */

export const notifyVendorApplied = (v: IVendor, categoryName: string) => {
  void send(
    adminEmail(),
    `[Vendors] New ${categoryName} application — ${v.businessName}`,
    layout(
      brand,
      "New vendor application",
      `<p><strong>${escape(v.businessName)}</strong> (${escape(categoryName)}) just signed up and is waiting for activation.</p>
       <p>Contact: ${escape(v.contactName)} · <a href="tel:${escape(v.phone)}">${escape(v.phone)}</a> · ${escape(v.email)}</p>
       <p>Please call them, then activate or reject the profile.</p>`,
      { label: "Review application", url: `${base()}/admin/vendors/${v._id}` }
    )
  );
  void sendSms(adminPhone(), `Tropica: new ${categoryName} vendor application from ${v.businessName} (${v.phone}). Review: ${base()}/admin/vendors/${v._id}`);
  void send(
    v.email,
    "We received your Tropica vendor application",
    layout(
      brand,
      "Application received",
      `<p>Hi ${escape(v.contactName)}, thanks for applying to the Tropica event services marketplace as a ${escape(categoryName)}.</p>
       <p>Our team will review your profile and <strong>call you</strong> at ${escape(v.phone)} shortly. Once activated, your profile goes live
       and customers can book you.</p>`,
      { label: "Open my vendor portal", url: `${base()}/vendor-portal` }
    )
  );
};

export const notifyVendorStatus = (v: IVendor, kind: "activated" | "rejected" | "info_requested" | "paused", reason?: string) => {
  const copy = {
    activated: { subject: "You're live on Tropica 🎉", title: "Your profile is live", body: "Your vendor profile is now visible to customers. Make sure your availability is up to date so you only get requests you can take.", sms: "your Tropica vendor profile is now LIVE. Customers can book you." },
    rejected: { subject: "Your Tropica vendor application", title: "Application update", body: "Unfortunately we can't activate your profile right now.", sms: "your Tropica vendor application was not approved. Check your email for details." },
    info_requested: { subject: "Tropica needs a bit more info", title: "More information needed", body: "Before we can activate your profile we need a few more details. Please update your profile in the vendor portal.", sms: "Tropica needs more info before activating your vendor profile. Please check your portal." },
    paused: { subject: "Your Tropica profile is paused", title: "Profile paused", body: "Your profile is temporarily hidden from customers.", sms: "your Tropica vendor profile has been paused." }
  }[kind];
  void send(
    v.email,
    copy.subject,
    layout(brand, copy.title, `<p>Hi ${escape(v.contactName)},</p><p>${copy.body}</p>${reason ? `<p><strong>Note from Tropica:</strong> ${escape(reason)}</p>` : ""}`, {
      label: "Open vendor portal",
      url: `${base()}/vendor-portal`
    })
  );
  void sendSms(v.phone, `Hi ${v.contactName.split(" ")[0]}, ${copy.sms}`);
};

export const notifyRatesSubmitted = (v: IVendor) => {
  void send(
    adminEmail(),
    `[Vendors] Rate change to approve — ${v.businessName}`,
    layout(brand, "Rate change waiting for approval", `<p><strong>${escape(v.businessName)}</strong> updated their rates/packages. The old rates stay live until you approve.</p>`, {
      label: "Review rates",
      url: `${base()}/admin/vendors/${v._id}`
    })
  );
  void sendSms(adminPhone(), `Tropica: ${v.businessName} submitted new vendor rates for approval. ${base()}/admin/vendors/${v._id}`);
};

export const notifyRatesDecided = (v: IVendor, approved: boolean, reason?: string) => {
  void send(
    v.email,
    approved ? "Your new rates are live" : "Your rate change wasn't approved",
    layout(
      brand,
      approved ? "Rates approved" : "Rate change not approved",
      `<p>Hi ${escape(v.contactName)},</p><p>${approved ? "Your updated rates and packages are now live." : "Your previous rates remain live."}</p>${reason ? `<p><strong>Note:</strong> ${escape(reason)}</p>` : ""}`,
      { label: "View my rates", url: `${base()}/vendor-portal/rates` }
    )
  );
};

/* ─── Bookings ───────────────────────────────────────────────────────── */

export const notifyVendorRequest = (b: IVendorBooking, v: IVendor) => {
  void send(
    v.email,
    `New booking request ${b.bookingNumber} — please respond`,
    layout(
      brand,
      "New booking request",
      `<p>${escape(b.customerName)} would like to book you.</p>${eventTable(b)}
       ${b.needsQuote ? "<p>This is a <strong>quote request</strong> — please send your price.</p>" : `<p>Your payout: <strong>${money(b.vendorPayout)}</strong></p>`}
       <p>Please accept or decline within ${b.respondByAt ? `by ${escape(b.respondByAt.toLocaleString("en-US", { timeZone: "America/New_York" }))}` : "24 hours"}.</p>`,
      { label: "Respond now", url: `${base()}/vendor-portal/requests` }
    )
  );
  void sendSms(v.phone, `Tropica: new booking request ${b.bookingNumber} for ${b.date} (${b.guests} guests). Respond: ${base()}/vendor-portal/requests`);
  void send(
    b.customerEmail,
    `Request sent to ${v.businessName}`,
    layout(
      brand,
      "Request sent",
      `<p>Hi ${escape(b.customerName)}, we've sent your request to <strong>${escape(v.businessName)}</strong>.</p>${eventTable(b)}
       <p>${b.needsQuote ? "They'll send you a quote." : `Price: <strong>${money(b.customerPrice)}</strong>.`} You'll get a payment link as soon as they accept.</p>`,
      { label: "View my event services", url: `${base()}/user/vendor-bookings` }
    )
  );
};

export const notifyVendorAccepted = (b: IVendorBooking, v: IVendor) => {
  void send(
    b.customerEmail,
    `${v.businessName} accepted your booking — complete payment`,
    layout(
      brand,
      "Your vendor said yes!",
      `<p>Hi ${escape(b.customerName)}, <strong>${escape(v.businessName)}</strong> is available for your event.</p>${eventTable(b)}
       ${b.vendorMessage ? `<p><em>“${escape(b.vendorMessage)}”</em></p>` : ""}
       <p>Total: <strong>${money(b.customerPrice)}</strong>${b.depositAmount < b.customerPrice ? ` — deposit due now ${money(b.depositAmount)}` : ""}.</p>`,
      { label: "Pay & confirm", url: `${base()}/user/vendor-bookings` }
    )
  );
  if (b.customerPhone) void sendSms(b.customerPhone, `Tropica: ${v.businessName} accepted your request for ${b.date}. Pay to confirm: ${base()}/user/vendor-bookings`);
};

export const notifyVendorDeclined = (b: IVendorBooking, v: IVendor) => {
  void send(
    b.customerEmail,
    `${v.businessName} isn't available`,
    layout(
      brand,
      "Request declined",
      `<p>Hi ${escape(b.customerName)}, unfortunately ${escape(v.businessName)} can't take your event on ${escape(b.date)}.</p>
       ${b.declineReason ? `<p>Reason: ${escape(b.declineReason)}</p>` : ""}<p>You can pick another ${escape(b.categoryName).toLowerCase()} when you update your booking add-ons, or contact Tropica and we'll help.</p>`,
      { label: "View my event services", url: `${base()}/user/vendor-bookings` }
    )
  );
};

export const notifyVendorBookingPaid = (b: IVendorBooking, v: IVendor) => {
  void send(
    v.email,
    `Confirmed: ${b.bookingNumber} on ${b.date}`,
    layout(
      brand,
      "Booking confirmed",
      `<p>The customer has paid — this booking is confirmed.</p>${eventTable(b)}
       <p>Customer: ${escape(b.customerName)} · ${escape(b.customerPhone || "")} · ${escape(b.customerEmail || "")}</p>
       <p>Your payout: <strong>${money(b.vendorPayout)}</strong> (paid by Tropica after the event).</p>`,
      { label: "View booking", url: `${base()}/vendor-portal/bookings` }
    )
  );
  void sendSms(v.phone, `Tropica: ${b.bookingNumber} on ${b.date} is CONFIRMED and paid.`);
  void send(
    b.customerEmail,
    `You're booked with ${v.businessName}`,
    layout(brand, "Payment received", `<p>Thanks ${escape(b.customerName)}! ${escape(v.businessName)} is confirmed for your event.</p>${eventTable(b)}<p>Paid: ${money(b.amountPaid)} of ${money(b.customerPrice)}.</p>`, {
      label: "View booking",
      url: `${base()}/user/vendor-bookings`
    })
  );
  void send(adminEmail(), `[Vendors] Paid ${b.bookingNumber} — ${v.businessName}`, layout(brand, "Vendor booking paid", `${eventTable(b)}<p>Customer paid ${money(b.amountPaid)} · vendor payout ${money(b.vendorPayout)} · Tropica ${money(b.commission)}</p>`));
};
