import logger from "../config/logger";
import AiConversation from "../models/AiConversation";
import SystemSettings from "../models/SystemSettings";
import { deliverReply } from "./ghlMessaging";
import { CONTACT, siteLinks } from "./knowledge";

/**
 * "No reply" follow-up for DM chats. Controlled from Admin → Settings (on/off + minutes).
 *
 * Rules:
 * - Only chats that STARTED after the follow-up was switched on (old conversations never get one).
 * - At most ONE follow-up per chat, ever.
 * - Sent when the customer goes quiet for N minutes after the bot's reply.
 * - Skipped when the bot already sent the booking link after their last message (e.g. they said "no thanks"),
 *   when a checkout/booking exists, when the bot is paused, or when a team callback is already requested.
 */

/** Only look at silences that just passed the limit — never sweep through older chats (e.g. after a restart). */
const WINDOW_MINUTES = 10;
/** A follow-up that fails to deliver is retried on the next runs, at most this many tries in total. */
const MAX_ATTEMPTS = 3;

export const idleNudgeMessage = (): string => {
  const links = siteLinks();
  return `Just checking in! 😊 Whenever you're ready, you can book your event here: ${links.venue}\nQuestions? Call Tropica at ${CONTACT.phone} — we're happy to help!`;
};

let running = false;
let repaired = false;

/**
 * One-time repair (runs once per server start, safe to repeat): before delivery failures were retried, a
 * failed follow-up still counted as "sent", so that chat could never get one. A follow-up that really went
 * out is saved in the chat's messages — if it isn't there, the claim was a failed send: free it again.
 */
const repairFailedClaims = async () => {
  if (repaired) return;
  repaired = true;
  const r = await AiConversation.updateMany(
    {
      idleNudgeSentAt: { $exists: true },
      idleNudgeAttempts: { $exists: false },
      messages: { $not: { $elemMatch: { role: "assistant", content: { $regex: "^Just checking in" } } } }
    },
    { $unset: { idleNudgeSentAt: 1 }, $set: { idleNudgeAttempts: 1 } }
  );
  if (r.modifiedCount) logger.info(`[AI] freed ${r.modifiedCount} follow-up(s) that had failed to deliver`);
};

export const runIdleNudge = async (): Promise<void> => {
  if (running) return;
  running = true;
  try {
    const s: any = await (SystemSettings as any).getSettings();
    if (!s.aiFollowUpEnabled || !s.aiFollowUpStartedAt) return;
    await repairFailedClaims();
    const minutes = Math.min(60, Math.max(1, Number(s.aiFollowUpMinutes) || 3));

    const now = Date.now();
    const filter = {
      // new chats only
      createdAt: { $gte: new Date(s.aiFollowUpStartedAt) },
      // one follow-up per chat, ever (a failed delivery frees it again, up to MAX_ATTEMPTS)
      idleNudgeSentAt: { $exists: false },
      idleNudgeAttempts: { $not: { $gte: MAX_ATTEMPTS } },
      aiPaused: { $ne: true },
      lastInboundAt: { $exists: true },
      lastReplyAt: { $lte: new Date(now - minutes * 60_000), $gte: new Date(now - (minutes + WINDOW_MINUTES) * 60_000) },
      // nothing that already has a checkout link / booking / team callback from this chat
      "draft.code": { $exists: false },
      "hold.bookingId": { $exists: false },
      "callback.requestedAt": { $exists: false },
      $expr: {
        $and: [
          // the bot's reply is the last word — the customer hasn't answered since
          { $gt: ["$lastReplyAt", "$lastInboundAt"] },
          // the bot hasn't already sent the booking link since their last message
          { $lt: [{ $ifNull: ["$linkSharedAt", new Date(0)] }, "$lastInboundAt"] }
        ]
      }
    };

    // Chats tried in this run — a failed one is retried on the NEXT run (1 min later), not instantly
    const tried: any[] = [];
    for (let i = 0; i < 50; i++) {
      // Claim atomically so two server instances never double-send
      const query: Record<string, unknown> = { ...filter, _id: { $nin: tried } };
      const conv = await AiConversation.findOneAndUpdate(query, { $set: { idleNudgeSentAt: new Date() } }, { new: true });
      if (!conv) break;
      tried.push(conv._id);

      const message = idleNudgeMessage();
      const sent = await deliverReply(conv.contactId, conv.channel, message).catch(() => false);
      if (sent) {
        await AiConversation.updateOne(
          { _id: conv._id },
          { $push: { messages: { role: "assistant", content: message, at: new Date() } }, $set: { linkSharedAt: new Date() } }
        );
        logger.info("[AI] no-reply follow-up sent", { contactId: conv.contactId });
      } else {
        // Not delivered: release the claim so the next run retries (counted, so it can't loop forever)
        await AiConversation.updateOne({ _id: conv._id }, { $unset: { idleNudgeSentAt: 1 }, $inc: { idleNudgeAttempts: 1 } });
        logger.warn("[AI] no-reply follow-up not delivered — will retry", { contactId: conv.contactId, channel: conv.channel });
      }
    }
  } catch (err: any) {
    logger.error("[AI] no-reply follow-up job failed", { error: err?.message });
  } finally {
    running = false;
  }
};
