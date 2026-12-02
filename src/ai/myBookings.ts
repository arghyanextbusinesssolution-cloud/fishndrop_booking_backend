import logger from "../config/logger";
import Booking from "../models/Booking";
import { addDaysYmd, nyToday, prettyDate, to12h } from "./dates";

/**
 * "I'm already booked" → find this customer's upcoming bookings made OUTSIDE the chat:
 *   1. website venue bookings (Booking) matched by the contact's phone / email
 *   2. appointments on this GHL contact (walkthrough calendar, event-space calendar)
 *
 * Privacy: a phone/email the customer TYPES could be someone else's, so the result only carries the date,
 * time, guest count and confirmed/pending — never names, amounts or payment details.
 */

const API = "https://services.leadconnectorhq.com";

const last10 = (phone?: string) => (phone || "").replace(/\D/g, "").slice(-10);
/** Matches the 10 digits with any formatting in between: "(646) 353-2633", "+16463532633", "646.353.2633". */
const phoneRegex = (digits: string) => new RegExp(`${digits.split("").join("\\D*")}$`);

const nyDate = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const nyTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false });

const websiteBookings = async (phone: string, email: string) => {
  const or: any[] = [];
  const d = last10(phone);
  if (d.length === 10) or.push({ customerPhone: phoneRegex(d) });
  if (email) or.push({ customerEmail: email.trim().toLowerCase() });
  if (!or.length) return [];

  const from = new Date(`${addDaysYmd(nyToday(), -1)}T00:00:00Z`);
  const rows: any[] = await Booking.find({ $or: or, status: { $ne: "cancelled" }, bookingDate: { $gte: from } })
    .select("bookingDate bookingTime durationHours partySize bookingType status paymentStatus occasion")
    .sort({ bookingDate: 1 })
    .limit(3)
    .lean();

  return rows.map((b) => {
    const date = new Date(b.bookingDate).toISOString().slice(0, 10);
    return {
      kind: b.bookingType === "private_event" ? "venue rental" : "table reservation",
      when: `${prettyDate(date)} at ${to12h(b.bookingTime)}`,
      hours: b.durationHours || undefined,
      guests: b.partySize,
      occasion: b.occasion || undefined,
      status: ["deposit_paid", "paid"].includes(b.paymentStatus) ? "confirmed" : "booked — payment not completed yet"
    };
  });
};

const ghlAppointments = async (contactId: string) => {
  const token = process.env.GHL_CALENDAR_TOKEN?.trim() || process.env.GHL_API_TOKEN?.trim();
  if (!token || !contactId) return [];
  const walkthroughCal = process.env.GHL_WALKTHROUGH_CALENDAR_ID?.trim();
  const eventSpaceCal = process.env.GHL_EVENT_SPACE_CALENDAR_ID?.trim();
  try {
    const res = await fetch(`${API}/contacts/${encodeURIComponent(contactId)}/appointments`, {
      headers: { Authorization: `Bearer ${token}`, Version: "2021-07-28", Accept: "application/json" }
    });
    if (!res.ok) {
      logger.warn("[AI] GHL contact appointments failed", { contactId, status: res.status });
      return [];
    }
    const json: any = await res.json();
    const events: any[] = json?.events || json?.appointments || [];
    const cutoff = Date.now() - 2 * 3600 * 1000;
    return events
      .filter((e) => e?.startTime && new Date(e.startTime).getTime() > cutoff)
      .filter((e) => !["cancelled", "invalid", "noshow"].includes(String(e.appointmentStatus || e.status || "").toLowerCase()))
      .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime())
      .slice(0, 3)
      .map((e) => ({
        kind:
          e.calendarId && e.calendarId === walkthroughCal
            ? "walkthrough (venue tour)"
            : e.calendarId && e.calendarId === eventSpaceCal
              ? "event space booking"
              : "appointment",
        when: `${prettyDate(nyDate(e.startTime))} at ${to12h(nyTime(e.startTime))}`,
        status: String(e.appointmentStatus || e.status || "booked").toLowerCase()
      }));
  } catch (err: any) {
    logger.warn("[AI] GHL contact appointments error", { contactId, error: err?.message });
    return [];
  }
};

export const findMyBookings = async (p: { contactId: string; phone?: string; email?: string }) => {
  const [site, appts] = await Promise.all([websiteBookings(p.phone || "", p.email || ""), ghlAppointments(p.contactId)]);
  const found = [...site, ...appts];
  if (found.length) {
    return {
      ok: true,
      found,
      note:
        "Tell them what you found (date, time, what it is, status) in one friendly line. Share ONLY these fields — no names, prices or payment amounts. Payment/balance/changes → offer the team (request_human_help)."
    };
  }
  const searched = [last10(p.phone).length === 10 ? "phone" : "", p.email ? "email" : ""].filter(Boolean);
  return {
    ok: true,
    found: [],
    searched: searched.length ? searched : ["this chat's contact only — no phone or email on file"],
    note: searched.length
      ? "Nothing upcoming under that phone/email. Don't say they have no booking — say you couldn't find it under that number/email, ask if they booked with a different number or email, and offer the team (request_human_help) or the phone number."
      : "No phone or email on file. Ask (once) for the phone number or email they booked with, then call find_my_bookings again with it."
  };
};
