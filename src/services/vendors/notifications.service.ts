import type { IVendor } from "../../models/Vendor";
import type { IVendorBooking } from "../../models/VendorBooking";
import { escape, layout, money, send, staffInbox } from "../marketplace/notifications.service";
import { getFrontendBaseUrl } from "../../utils/siteUrl";
import { isGhlVendorNotifyEnabled, sendGHLVendorEvent } from "../../integrations/ghl";
import type { VendorGhlEvent, VendorGhlRecipient } from "../../integrations/ghl";

/**
 * Vendor marketplace notifications. All fire-and-forget.
 *
 * GHL is the channel: when GHL_VENDOR_WEBHOOK_URL is set, every notification is sent to that webhook (one call per
 * recipient, with ready-made SMS + email text) and the GHL workflow delivers it. No emails/SMS are sent from here then.
 * Until that URL is set, the emails below go out directly so nothing is lost (no SMS).
 */

const brand = { name: "Event Services" };
const adminEmail = () => process.env.VENDOR_ADMIN_EMAIL || staffInbox();
const base = () => getFrontendBaseUrl();
const viaGhl = () => isGhlVendorNotifyEnabled();

const first = (name?: string) => (name || "").trim().split(/\s+/)[0] || "there";
const when = (b: IVendorBooking) => `${b.date}${b.startTime ? ` ${b.startTime}${b.endTime ? `–${b.endTime}` : ""}` : ""}`;

const vendorData = (v: IVendor, categoryName?: string) => ({
  vendorId: String(v._id),
  vendorBusinessName: v.businessName,
  vendorContactName: v.contactName,
  vendorEmail: v.email,
  vendorPhone: v.phone,
  vendorCategory: categoryName || v.categorySlug,
  vendorStatus: v.status,
  vendorAdminUrl: `${base()}/admin/vendors/${v._id}`
});

const bookingData = (b: IVendorBooking, v: IVendor) => ({
  ...vendorData(v, b.categoryName),
  bookingNumber: b.bookingNumber,
  service: `${b.categoryName} · ${b.optionName}`,
  eventDate: b.date,
  startTime: b.startTime || "",
  endTime: b.endTime || "",
  guests: b.guests,
  venueName: b.venueName || "",
  occasion: b.occasion || "",
  needsQuote: b.needsQuote ? "yes" : "no",
  customerName: b.customerName,
  customerEmail: b.customerEmail || "",
  customerPhone: b.customerPhone || "",
  customerPrice: b.customerPrice,
  vendorPayout: b.vendorPayout,
  commission: b.commission,
  depositAmount: b.depositAmount,
  amountPaid: b.amountPaid,
  remainingAmount: b.remainingAmount,
  bookingStatus: b.status,
  declineReason: b.declineReason || "",
  vendorMessage: b.vendorMessage || ""
});

const tagFor = (event: VendorGhlEvent) =>
  event
    .split("_")
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");

const toGhl = (
  event: VendorGhlEvent,
  recipient: VendorGhlRecipient,
  who: { name?: string; email?: string; phone?: string },
  text: { sms: string; subject: string; body: string; link: string; linkLabel: string },
  data: Record<string, unknown>
) =>
  void sendGHLVendorEvent({
    event,
    recipient,
    name: who.name,
    email: who.email,
    phone: who.phone,
    ghlTag: tagFor(event),
    smsText: text.sms,
    emailSubject: text.subject,
    emailBody: text.body,
    link: text.link,
    linkLabel: text.linkLabel,
    data
  });

const eventTable = (b: IVendorBooking) => `
  <table style="width:100%;border-collapse:collapse;margin:12px 0;font-size:14px">
    <tr><td style="padding:4px 0;color:#777">Request</td><td style="text-align:right">${escape(b.bookingNumber)}</td></tr>
    <tr><td style="padding:4px 0;color:#777">Service</td><td style="text-align:right">${escape(b.categoryName)} · ${escape(b.optionName)}</td></tr>
    <tr><td style="padding:4px 0;color:#777">Date</td><td style="text-align:right">${escape(b.date)}${b.startTime ? ` · ${escape(b.startTime)}${b.endTime ? `–${escape(b.endTime)}` : ""}` : ""}</td></tr>
    <tr><td style="padding:4px 0;color:#777">Guests</td><td style="text-align:right">${b.guests}</td></tr>
    ${b.venueName ? `<tr><td style="padding:4px 0;color:#777">Venue</td><td style="text-align:right">${escape(b.venueName)}</td></tr>` : ""}
    ${b.occasion ? `<tr><td style="padding:4px 0;color:#777">Occasion</td><td style="text-align:right">${escape(b.occasion)}</td></tr>` : ""}
  </table>`;

/** Plain-text version of the event details, for GHL emails. */
const eventLines = (b: IVendorBooking) =>
  [
    `Request: ${b.bookingNumber}`,
    `Service: ${b.categoryName} · ${b.optionName}`,
    `Date: ${when(b)}`,
    `Guests: ${b.guests}`,
    b.venueName ? `Venue: ${b.venueName}` : "",
    b.occasion ? `Occasion: ${b.occasion}` : ""
  ]
    .filter(Boolean)
    .join("\n");

/* ─── Onboarding ─────────────────────────────────────────────────────── */

export const notifyVendorApplied = (v: IVendor, categoryName: string) => {
  const reviewUrl = `${base()}/admin/vendors/${v._id}`;
  if (viaGhl()) {
    toGhl(
      "vendor_applied",
      "admin",
      {},
      {
        sms: `Tropica: new ${categoryName} vendor application from ${v.businessName} (${v.phone}). Review: ${reviewUrl}`,
        subject: `[Vendors] New ${categoryName} application — ${v.businessName}`,
        body: `${v.businessName} (${categoryName}) just signed up and is waiting for activation.\nContact: ${v.contactName} · ${v.phone} · ${v.email}\nPlease call them, then activate or reject the profile.`,
        link: reviewUrl,
        linkLabel: "Review application"
      },
      vendorData(v, categoryName)
    );
    toGhl(
      "vendor_applied",
      "vendor",
      { name: v.contactName, email: v.email, phone: v.phone },
      {
        sms: `Hi ${first(v.contactName)}, thanks for applying to Tropica as a ${categoryName}! Our team will call you at ${v.phone} shortly to review your profile.`,
        subject: "We received your Tropica vendor application",
        body: `Hi ${first(v.contactName)}, thanks for applying to the Tropica event services marketplace as a ${categoryName}.\nOur team will review your profile and call you at ${v.phone} shortly. Once activated, your profile goes live and customers can book you.`,
        link: `${base()}/vendor-portal`,
        linkLabel: "Open my vendor portal"
      },
      vendorData(v, categoryName)
    );
    return;
  }
  void send(
    adminEmail(),
    `[Vendors] New ${categoryName} application — ${v.businessName}`,
    layout(
      brand,
      "New vendor application",
      `<p><strong>${escape(v.businessName)}</strong> (${escape(categoryName)}) just signed up and is waiting for activation.</p>
       <p>Contact: ${escape(v.contactName)} · <a href="tel:${escape(v.phone)}">${escape(v.phone)}</a> · ${escape(v.email)}</p>
       <p>Please call them, then activate or reject the profile.</p>`,
      { label: "Review application", url: reviewUrl }
    )
  );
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
  if (viaGhl()) {
    toGhl(
      `vendor_${kind}` as VendorGhlEvent,
      "vendor",
      { name: v.contactName, email: v.email, phone: v.phone },
      {
        sms: `Hi ${first(v.contactName)}, ${copy.sms}`,
        subject: copy.subject,
        body: `Hi ${first(v.contactName)},\n${copy.body}${reason ? `\nNote from Tropica: ${reason}` : ""}`,
        link: `${base()}/vendor-portal`,
        linkLabel: "Open vendor portal"
      },
      { ...vendorData(v), reason: reason || "" }
    );
    return;
  }
  void send(
    v.email,
    copy.subject,
    layout(brand, copy.title, `<p>Hi ${escape(v.contactName)},</p><p>${copy.body}</p>${reason ? `<p><strong>Note from Tropica:</strong> ${escape(reason)}</p>` : ""}`, {
      label: "Open vendor portal",
      url: `${base()}/vendor-portal`
    })
  );
};

export const notifyRatesSubmitted = (v: IVendor) => {
  const reviewUrl = `${base()}/admin/vendors/${v._id}`;
  if (viaGhl()) {
    toGhl(
      "vendor_rates_submitted",
      "admin",
      {},
      {
        sms: `Tropica: ${v.businessName} submitted new vendor rates for approval. ${reviewUrl}`,
        subject: `[Vendors] Rate change to approve — ${v.businessName}`,
        body: `${v.businessName} updated their rates/packages. The old rates stay live until you approve.`,
        link: reviewUrl,
        linkLabel: "Review rates"
      },
      vendorData(v)
    );
    return;
  }
  void send(
    adminEmail(),
    `[Vendors] Rate change to approve — ${v.businessName}`,
    layout(brand, "Rate change waiting for approval", `<p><strong>${escape(v.businessName)}</strong> updated their rates/packages. The old rates stay live until you approve.</p>`, {
      label: "Review rates",
      url: reviewUrl
    })
  );
};

export const notifyRatesDecided = (v: IVendor, approved: boolean, reason?: string) => {
  if (viaGhl()) {
    toGhl(
      approved ? "vendor_rates_approved" : "vendor_rates_rejected",
      "vendor",
      { name: v.contactName, email: v.email, phone: v.phone },
      {
        sms: `Hi ${first(v.contactName)}, ${approved ? "your new Tropica rates are now live." : "your Tropica rate change wasn't approved — your previous rates stay live."}`,
        subject: approved ? "Your new rates are live" : "Your rate change wasn't approved",
        body: `Hi ${first(v.contactName)},\n${approved ? "Your updated rates and packages are now live." : "Your previous rates remain live."}${reason ? `\nNote: ${reason}` : ""}`,
        link: `${base()}/vendor-portal/rates`,
        linkLabel: "View my rates"
      },
      { ...vendorData(v), reason: reason || "" }
    );
    return;
  }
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
  const respondBy = b.respondByAt ? `by ${b.respondByAt.toLocaleString("en-US", { timeZone: "America/New_York" })}` : "within 24 hours";
  if (viaGhl()) {
    toGhl(
      "vendor_booking_requested",
      "vendor",
      { name: v.contactName, email: v.email, phone: v.phone },
      {
        sms: `Tropica: new booking request ${b.bookingNumber} for ${b.date} (${b.guests} guests). Please respond ${respondBy}: ${base()}/vendor-portal/requests`,
        subject: `New booking request ${b.bookingNumber} — please respond`,
        body: `${b.customerName} would like to book you.\n${eventLines(b)}\n${b.needsQuote ? "This is a quote request — please send your price." : `Your payout: ${money(b.vendorPayout)}`}\nPlease accept or decline ${respondBy}.`,
        link: `${base()}/vendor-portal/requests`,
        linkLabel: "Respond now"
      },
      bookingData(b, v)
    );
    if (b.customerEmail || b.customerPhone)
      toGhl(
        "vendor_booking_requested",
        "customer",
        { name: b.customerName, email: b.customerEmail, phone: b.customerPhone },
        {
          sms: `Tropica: we've sent your ${b.categoryName} request for ${b.date} to ${v.businessName}. You'll get a payment link as soon as they accept.`,
          subject: `Request sent to ${v.businessName}`,
          body: `Hi ${first(b.customerName)}, we've sent your request to ${v.businessName}.\n${eventLines(b)}\n${b.needsQuote ? "They'll send you a quote." : `Price: ${money(b.customerPrice)}.`} You'll get a payment link as soon as they accept.`,
          link: `${base()}/user/vendor-bookings`,
          linkLabel: "View my event services"
        },
        bookingData(b, v)
      );
    return;
  }
  void send(
    v.email,
    `New booking request ${b.bookingNumber} — please respond`,
    layout(
      brand,
      "New booking request",
      `<p>${escape(b.customerName)} would like to book you.</p>${eventTable(b)}
       ${b.needsQuote ? "<p>This is a <strong>quote request</strong> — please send your price.</p>" : `<p>Your payout: <strong>${money(b.vendorPayout)}</strong></p>`}
       <p>Please accept or decline ${escape(respondBy)}.</p>`,
      { label: "Respond now", url: `${base()}/vendor-portal/requests` }
    )
  );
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
  const due = `Total: ${money(b.customerPrice)}${b.depositAmount < b.customerPrice ? ` — deposit due now ${money(b.depositAmount)}` : ""}.`;
  if (viaGhl()) {
    toGhl(
      "vendor_booking_accepted",
      "customer",
      { name: b.customerName, email: b.customerEmail, phone: b.customerPhone },
      {
        sms: `Tropica: ${v.businessName} accepted your request for ${b.date}. Pay to confirm: ${base()}/user/vendor-bookings`,
        subject: `${v.businessName} accepted your booking — complete payment`,
        body: `Hi ${first(b.customerName)}, ${v.businessName} is available for your event.\n${eventLines(b)}${b.vendorMessage ? `\n"${b.vendorMessage}"` : ""}\n${due}`,
        link: `${base()}/user/vendor-bookings`,
        linkLabel: "Pay & confirm"
      },
      bookingData(b, v)
    );
    return;
  }
  void send(
    b.customerEmail,
    `${v.businessName} accepted your booking — complete payment`,
    layout(
      brand,
      "Your vendor said yes!",
      `<p>Hi ${escape(b.customerName)}, <strong>${escape(v.businessName)}</strong> is available for your event.</p>${eventTable(b)}
       ${b.vendorMessage ? `<p><em>“${escape(b.vendorMessage)}”</em></p>` : ""}
       <p>${escape(due)}</p>`,
      { label: "Pay & confirm", url: `${base()}/user/vendor-bookings` }
    )
  );
};

export const notifyVendorDeclined = (b: IVendorBooking, v: IVendor) => {
  if (viaGhl()) {
    toGhl(
      "vendor_booking_declined",
      "customer",
      { name: b.customerName, email: b.customerEmail, phone: b.customerPhone },
      {
        sms: `Tropica: ${v.businessName} isn't available on ${b.date}. You can pick another ${b.categoryName.toLowerCase()} in your booking add-ons, or call us and we'll help.`,
        subject: `${v.businessName} isn't available`,
        body: `Hi ${first(b.customerName)}, unfortunately ${v.businessName} can't take your event on ${b.date}.${b.declineReason ? `\nReason: ${b.declineReason}` : ""}\nYou can pick another ${b.categoryName.toLowerCase()} when you update your booking add-ons, or contact Tropica and we'll help.`,
        link: `${base()}/user/vendor-bookings`,
        linkLabel: "View my event services"
      },
      bookingData(b, v)
    );
    return;
  }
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
  if (viaGhl()) {
    const data = bookingData(b, v);
    toGhl(
      "vendor_booking_paid",
      "vendor",
      { name: v.contactName, email: v.email, phone: v.phone },
      {
        sms: `Tropica: ${b.bookingNumber} on ${b.date} is CONFIRMED and paid. Your payout: ${money(b.vendorPayout)}.`,
        subject: `Confirmed: ${b.bookingNumber} on ${b.date}`,
        body: `The customer has paid — this booking is confirmed.\n${eventLines(b)}\nCustomer: ${b.customerName} · ${b.customerPhone || ""} · ${b.customerEmail || ""}\nYour payout: ${money(b.vendorPayout)} (paid by Tropica after the event).`,
        link: `${base()}/vendor-portal/bookings`,
        linkLabel: "View booking"
      },
      data
    );
    toGhl(
      "vendor_booking_paid",
      "customer",
      { name: b.customerName, email: b.customerEmail, phone: b.customerPhone },
      {
        sms: `Tropica: payment received — ${v.businessName} is confirmed for your event on ${b.date}.`,
        subject: `You're booked with ${v.businessName}`,
        body: `Thanks ${first(b.customerName)}! ${v.businessName} is confirmed for your event.\n${eventLines(b)}\nPaid: ${money(b.amountPaid)} of ${money(b.customerPrice)}.`,
        link: `${base()}/user/vendor-bookings`,
        linkLabel: "View booking"
      },
      data
    );
    toGhl(
      "vendor_booking_paid",
      "admin",
      {},
      {
        sms: `Tropica: vendor booking ${b.bookingNumber} paid — ${v.businessName}, ${b.date}. Customer paid ${money(b.amountPaid)}, vendor payout ${money(b.vendorPayout)}.`,
        subject: `[Vendors] Paid ${b.bookingNumber} — ${v.businessName}`,
        body: `${eventLines(b)}\nCustomer paid ${money(b.amountPaid)} · vendor payout ${money(b.vendorPayout)} · Tropica ${money(b.commission)}`,
        link: `${base()}/admin/vendor-bookings`,
        linkLabel: "View vendor bookings"
      },
      data
    );
    return;
  }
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
