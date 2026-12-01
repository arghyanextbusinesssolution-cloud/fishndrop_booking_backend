import logger from "../config/logger";
import AiConversation from "../models/AiConversation";
import { deliverReply } from "./ghlMessaging";
import { CONTACT, EXTERNAL_LINKS, siteLinks } from "./knowledge";

/**
 * "Still there?" follow-up for DM chats: when the customer goes quiet for 5 minutes after our reply,
 * send ONE message with the booking link, the walkthrough link and the team's number.
 * Sent at most once per silence (a new customer message re-arms it). Off with AI_IDLE_NUDGE_ENABLED=false.
 */
const IDLE_MINUTES = Number(process.env.AI_IDLE_NUDGE_MINUTES) || 5;
/** Don't nudge chats that went quiet long ago (e.g. right after a server restart). */
const MAX_AGE_MINUTES = 60;

export const isIdleNudgeEnabled = () => (process.env.AI_IDLE_NUDGE_ENABLED || "true").toLowerCase() !== "false";

export const idleNudgeMessage = (): string => {
  const links = siteLinks();
  return `Just checking in! 😊 Whenever you're ready, you can book your event here: ${links.venue}\nWant to see the space first? Schedule a walkthrough: ${EXTERNAL_LINKS.walkthrough}\nOr call our team at ${CONTACT.phone} — we're happy to help!`;
};

let running = false;

export const runIdleNudge = async (): Promise<void> => {
  if (!isIdleNudgeEnabled() || running) return;
  running = true;
  try {
    const now = Date.now();
    const filter = {
      aiPaused: { $ne: true },
      lastReplyAt: { $lte: new Date(now - IDLE_MINUTES * 60_000), $gte: new Date(now - MAX_AGE_MINUTES * 60_000) },
      // nothing that already has a checkout link / booking from this chat
      "draft.code": { $exists: false },
      "hold.bookingId": { $exists: false },
      $expr: {
        $and: [
          // our reply is the last word — the customer hasn't answered since
          { $gt: ["$lastReplyAt", { $ifNull: ["$lastInboundAt", new Date(0)] }] },
          // not nudged yet for this silence (a new customer message re-arms it)
          { $lt: [{ $ifNull: ["$idleNudgeSentAt", new Date(0)] }, { $ifNull: ["$lastInboundAt", new Date(0)] }] }
        ]
      }
    };

    for (let i = 0; i < 50; i++) {
      // Claim atomically so two server instances never double-send
      const conv = await AiConversation.findOneAndUpdate(filter, { $set: { idleNudgeSentAt: new Date() } }, { new: true });
      if (!conv) break;
      // A callback is already on its way — the team has it
      if (conv.callback?.requestedAt && now - new Date(conv.callback.requestedAt).getTime() < 24 * 3600_000) continue;

      const message = idleNudgeMessage();
      const sent = await deliverReply(conv.contactId, conv.channel, message).catch(() => false);
      if (sent) {
        await AiConversation.updateOne(
          { _id: conv._id },
          { $push: { messages: { role: "assistant", content: message, at: new Date() } }, $set: { linkSharedAt: new Date() } }
        );
        logger.info("[AI] idle follow-up sent", { contactId: conv.contactId });
      } else {
        logger.warn("[AI] idle follow-up not delivered", { contactId: conv.contactId });
      }
    }
  } catch (err: any) {
    logger.error("[AI] idle follow-up job failed", { error: err?.message });
  } finally {
    running = false;
  }
};
