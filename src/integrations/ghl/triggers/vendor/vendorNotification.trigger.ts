import { safeTrigger } from "../../client";
import { getClientConfig, getWebhookUrl } from "../../config";
import { nowIso, splitName } from "../../helpers/common";

/**
 * Every event-services vendor notification goes through ONE GHL inbound webhook (GHL_VENDOR_WEBHOOK_URL).
 * One call per recipient, so the GHL workflow only has to:
 *   1. Create/Update the contact from firstName / lastName / email / phone (skip for recipient "admin"),
 *   2. Branch on "recipient" (vendor / customer / admin) — or on "event" for custom wording,
 *   3. Send SMS {{smsText}} and email {{emailSubject}} / {{emailBody}}, plus {{link}} for the button.
 * Tag "ghlTag" is added for filtering (e.g. "Vendor Applied").
 */

export type VendorGhlEvent =
  | "vendor_applied"
  | "vendor_activated"
  | "vendor_rejected"
  | "vendor_info_requested"
  | "vendor_paused"
  | "vendor_rates_submitted"
  | "vendor_rates_approved"
  | "vendor_rates_rejected"
  | "vendor_booking_requested"
  | "vendor_booking_accepted"
  | "vendor_booking_declined"
  | "vendor_booking_paid";

export type VendorGhlRecipient = "vendor" | "customer" | "admin";

export interface VendorGhlMessage {
  event: VendorGhlEvent;
  recipient: VendorGhlRecipient;
  /** Who gets it (admin: leave empty — the GHL workflow uses its internal notification). */
  name?: string;
  email?: string;
  phone?: string;
  ghlTag: string;
  smsText: string;
  emailSubject: string;
  /** Plain text, line breaks allowed. */
  emailBody: string;
  link: string;
  linkLabel: string;
  /** Vendor / booking details for custom templates. */
  data: Record<string, unknown>;
}

/** True when vendor notifications should go through GHL (webhook URL set and GHL calls enabled). */
export const isGhlVendorNotifyEnabled = (): boolean => getClientConfig().enabled && Boolean(getWebhookUrl("vendor"));

export const sendGHLVendorEvent = async (m: VendorGhlMessage): Promise<void> => {
  await safeTrigger(m.event, () => {
    const { firstName, lastName } = splitName(m.name || "", m.recipient === "admin" ? "Tropica" : "");
    return {
      webhook: "vendor",
      event: m.event,
      ref: String(m.data.vendorId || m.data.bookingNumber || ""),
      payload: {
        event: m.event,
        recipient: m.recipient,
        isAdmin: m.recipient === "admin" ? "yes" : "no",
        firstName,
        lastName,
        name: m.name || "",
        email: m.email || "",
        phone: m.phone || "",
        ghlTag: m.ghlTag,
        smsText: m.smsText,
        emailSubject: m.emailSubject,
        emailBody: m.emailBody,
        link: m.link,
        linkLabel: m.linkLabel,
        ...flatten(m.data),
        timestamp: nowIso()
      }
    };
  });
};

/** GHL custom values read flat keys best — nested objects become "a_b" keys, arrays become comma lists. */
const flatten = (obj: Record<string, unknown>, prefix = ""): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}_${k}` : k;
    if (v === undefined || v === null) out[key] = "";
    else if (Array.isArray(v)) out[key] = v.join(", ");
    else if (v instanceof Date) out[key] = v.toISOString();
    else if (typeof v === "object") Object.assign(out, flatten(v as Record<string, unknown>, key));
    else out[key] = v;
  }
  return out;
};
