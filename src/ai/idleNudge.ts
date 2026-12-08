import logger from "../config/logger";
import AiConversation from "../models/AiConversation";
import SystemSettings from "../models/SystemSettings";
import { deliverReply } from "./ghlMessaging";
import { CONTACT, isSomberOccasion, siteLinks } from "./knowledge";

/**
 * "No reply" follow-up for DM chats. Controlled from Admin → Settings (on/off + minutes).
 *
 * Rules:
 * - After EACH bot reply, if the customer stays quiet for N minutes, send one follow-up.
 * - Never a follow-up right after a follow-up: after one goes out, the chat needs at least N more messages
 *   (customer + bot, admin setting, default 10) before the next follow-up.
 * - Only chats that STARTED after the follow-up was switched on — plus a ONE-TIME catch-up of the 12 newest
 *   chats the first time this runs after going live.
 * - Skipped when the bot already sent the booking link after their last message (e.g. they said "no thanks"),
 *   when a checkout/booking exists, when the bot is paused, or when a team callback is already requested.
 * - A failed delivery is retried (max 3 tries per bot reply).
 */

/** Only look at silences that just passed the limit — never sweep through older chats (e.g. after a restart). */
const WINDOW_MINUTES = 10;
/** A follow-up that fails to deliver is retried on the next runs, at most this many tries per bot reply. */
const MAX_ATTEMPTS = 3;
/** One-time catch-up at go-live: how many of the newest chats to check. */
const CATCH_UP_CHATS = 12;
/** Instagram / Facebook only allow page messages within 24h of the customer's last message. */
const MESSAGING_WINDOW_MS = 24 * 3600_000;

const EPOCH = new Date(0);

export const idleNudgeMessage = (somber = false): string => {
  const links = siteLinks();
  if (somber) {
    // Repass / funeral / memorial chats: gentle wording, no emoji
    return `Just following up. Whenever you're ready, you can see open dates and reserve the space for the repass here: ${links.venue}
If it's easier, call us at ${CONTACT.phone} and our team will take care of the details for you.`;
  }
  return `Just checking in! 😊 Whenever you're ready, you can book your event here: ${links.venue}\nQuestions? Call Tropica at ${CONTACT.phone} — we're happy to help!`;
};

/** Everything that makes a chat due for a follow-up, apart from timing. `gap` = messages needed between follow-ups. */
const dueFilter = (gap: number) => ({
  idleNudgeAttempts: { $not: { $gte: MAX_ATTEMPTS } },
  aiPaused: { $ne: true },
  lastInboundAt: { $exists: true },
  lastReplyAt: { $exists: true },
  // nothing that already has a checkout link / booking / team callback from this chat
  "draft.code": { $exists: false },
  "hold.bookingId": { $exists: false },
  "callback.requestedAt": { $exists: false },
  $expr: {
    $and: [
      // the bot's reply is the last word — the customer hasn't answered since
      { $gt: ["$lastReplyAt", "$lastInboundAt"] },
      // no follow-up yet for this bot reply (so never two in a row)
      { $lt: [{ $ifNull: ["$idleNudgeSentAt", EPOCH] }, "$lastReplyAt"] },
      // first follow-up in this chat, or enough messages since the last one
      { $or: [{ $eq: [{ $type: "$idleNudgeSentAt" }, "missing"] }, { $gte: [{ $ifNull: ["$msgsSinceNudge", 0] }, gap] }] },
      // the bot hasn't already sent the booking link since their last message
      { $lt: [{ $ifNull: ["$linkSharedAt", EPOCH] }, "$lastInboundAt"] }
    ]
  }
});

/**
 * Claims one chat matching `query` atomically (so two servers never double-send) and sends the follow-up.
 * Returns the chat id that was tried, or null when nothing matched.
 */
const sendNext = async (query: Record<string, unknown>): Promise<{ id: unknown; sent: boolean } | null> => {
  const conv = await AiConversation.findOneAndUpdate(query, { $set: { idleNudgeSentAt: new Date() } }, { new: true });
  if (!conv) return null;

  const somber =
    isSomberOccasion(conv.inquiry?.occasion) || (conv.messages || []).some((m) => m.role === "user" && isSomberOccasion(m.content));
  const message = idleNudgeMessage(somber);
  const sent = await deliverReply(conv.contactId, conv.channel, message).catch(() => false);
  if (sent) {
    // Note: lastReplyAt is NOT touched — a follow-up isn't a bot reply, so it can't trigger another follow-up
    await AiConversation.updateOne(
      { _id: conv._id },
      { $push: { messages: { role: "assistant", content: message, at: new Date() } }, $set: { linkSharedAt: new Date(), msgsSinceNudge: 0 } }
    );
    logger.info("[AI] no-reply follow-up sent", { contactId: conv.contactId });
  } else {
    // Not delivered: release the claim so a later run retries (counted, so it can't loop forever)
    await AiConversation.updateOne({ _id: conv._id }, { $unset: { idleNudgeSentAt: 1 }, $inc: { idleNudgeAttempts: 1 } });
    logger.warn("[AI] no-reply follow-up not delivered — will retry", { contactId: conv.contactId, channel: conv.channel });
  }
  return { id: conv._id, sent };
};

/** ONE TIME, the first run after going live: follow up the 12 newest chats that are waiting on the customer. */
const catchUpOnce = async (minutes: number, gap: number) => {
  // Claim the one-time run atomically — only one server, and never again after a restart
  const claimed = await (SystemSettings as any).findOneAndUpdate(
    { aiFollowUpBackfillAt: { $exists: false } },
    { $set: { aiFollowUpBackfillAt: new Date() } },
    { new: true }
  );
  if (!claimed) return;

  const now = Date.now();
  const newest = await AiConversation.find({ lastInboundAt: { $exists: true } })
    .sort({ lastInboundAt: -1 })
    .limit(CATCH_UP_CHATS)
    .select("_id")
    .lean();

  let sent = 0;
  for (const c of newest) {
    const r = await sendNext({
      ...dueFilter(gap),
      _id: c._id,
      // quiet for at least N minutes, and still inside Instagram/Facebook's 24-hour reply window
      lastReplyAt: { $lte: new Date(now - minutes * 60_000) },
      lastInboundAt: { $gte: new Date(now - MESSAGING_WINDOW_MS) }
    });
    if (r?.sent) sent += 1;
  }
  logger.info(`[AI] one-time follow-up catch-up: sent ${sent} of ${newest.length} newest chats`);
};

let running = false;

export const runIdleNudge = async (): Promise<void> => {
  if (running) return;
  running = true;
  try {
    const s: any = await (SystemSettings as any).getSettings();
    if (!s.aiFollowUpEnabled || !s.aiFollowUpStartedAt) return;
    const minutes = Math.min(60, Math.max(1, Number(s.aiFollowUpMinutes) || 3));
    const gap = Math.min(100, Math.max(1, Number(s.aiFollowUpGapMessages) || 10));

    if (!s.aiFollowUpBackfillAt) await catchUpOnce(minutes, gap);

    const now = Date.now();
    const base = {
      ...dueFilter(gap),
      // new chats only
      createdAt: { $gte: new Date(s.aiFollowUpStartedAt) },
      lastReplyAt: { $lte: new Date(now - minutes * 60_000), $gte: new Date(now - (minutes + WINDOW_MINUTES) * 60_000) }
    };

    // Chats tried in this run — a failed one is retried on the NEXT run (1 min later), not instantly
    const tried: unknown[] = [];
    for (let i = 0; i < 50; i++) {
      const r = await sendNext({ ...base, _id: { $nin: tried } });
      if (!r) break;
      tried.push(r.id);
    }
  } catch (err: any) {
    logger.error("[AI] no-reply follow-up job failed", { error: err?.message });
  } finally {
    running = false;
  }
};
