import logger from "../config/logger";
import { formatToE164 } from "../services/twilioVerify.service";

/**
 * Plain outbound SMS (alerts, not OTP). Uses Twilio Messaging when TWILIO_ACCOUNT_SID,
 * TWILIO_AUTH_TOKEN and either TWILIO_FROM_NUMBER or TWILIO_MESSAGING_SERVICE_SID are set;
 * otherwise it only logs. Never throws.
 */

let factory: any = null;
try {
  factory = require("twilio");
} catch {
  factory = null;
}

export const smsConfigured = () =>
  Boolean(
    factory &&
      process.env.TWILIO_ACCOUNT_SID &&
      process.env.TWILIO_AUTH_TOKEN &&
      (process.env.TWILIO_FROM_NUMBER || process.env.TWILIO_MESSAGING_SERVICE_SID)
  );

export const sendSms = async (to: string | undefined | null, body: string): Promise<void> => {
  if (!to) return;
  if (!smsConfigured()) {
    logger.warn(`[SMS] Not configured (set TWILIO_FROM_NUMBER) — would text ${to}: ${body}`);
    return;
  }
  try {
    const client = factory(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
    await client.messages.create({
      to: formatToE164(to),
      body: body.slice(0, 1500),
      ...(process.env.TWILIO_MESSAGING_SERVICE_SID
        ? { messagingServiceSid: process.env.TWILIO_MESSAGING_SERVICE_SID }
        : { from: process.env.TWILIO_FROM_NUMBER })
    });
  } catch (err: any) {
    logger.error(`[SMS] Failed to text ${to}`, { error: err.message });
  }
};
