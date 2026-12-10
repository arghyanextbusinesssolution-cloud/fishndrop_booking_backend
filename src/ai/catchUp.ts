import logger from "../config/logger";
import AiConversation from "../models/AiConversation";
import SystemSettings from "../models/SystemSettings";
import { processInboundMessage } from "./assistant.service";
import { hasGhlApi, sendReplyToWebhook, sendSocialReply } from "./ghlMessaging";

/**
 * Catch-up after a deploy: answers Instagram / Facebook DMs that never reached the bot (e.g. GHL's webhook was
 * blocked) and are still waiting for a reply.
 *
 * - Reads the newest DM_CHATS_TO_CHECK Instagram/Facebook chats in full, straight from GHL (our database doesn't
 *   have the missed messages).
 * - Answers the customer messages the bot never received — also when our "Just checking in" follow-up went out
 *   after them — inside Meta's 24-hour reply window. A chat a team member already answered after those messages is
 *   left alone; a chat a team member took over stays silent.
 * - Loads the chat's GHL history into the bot first, so it replies with the full context.
 * - Runs on EVERY deploy / server start, only on the live server (NODE_ENV=production). Safe to repeat: a message
 *   the bot already stored is never answered again. A short lock stops two runs within CATCH_UP_LOCK_MS (quick
 *   restarts, several processes). Turn it off with AI_CATCH_UP_ON_DEPLOY=false.
 */

/** Two catch-ups never start within this window of each other. */
const CATCH_UP_LOCK_MS = 10 * 60_000;
/** How many of the newest Instagram/Facebook chats to read. */
const DM_CHATS_TO_CHECK = 3;
/** GHL's newest conversations also hold calls / SMS / email — read this many to find the DM chats among them. */
const CONVERSATIONS_TO_SCAN = 60;
/** Messages newer than this may still be on their way through the webhook — leave them to it. */
const MIN_AGE_MS = 2 * 60_000;
const HISTORY_MESSAGES = 40;
/** Meta only allows page replies within 24h of the customer's last message — keep a safety margin. */
const REPLY_WINDOW_MS = 23 * 3600_000;
const START_DELAY_MS = 60_000;
const GAP_BETWEEN_CHATS_MS = 4_000;

const API = "https://services.leadconnectorhq.com";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const headers = () => ({
  Authorization: `Bearer ${process.env.GHL_API_TOKEN?.trim()}`,
  Version: "2021-04-15",
  Accept: "application/json"
});

const channelOf = (type: unknown): "instagram" | "facebook" | null => {
  const t = String(type || "").toUpperCase();
  if (t.includes("INSTAGRAM")) return "instagram";
  if (t.includes("FACEBOOK")) return "facebook";
  return null;
};

interface GhlMessage {
  id: string;
  direction: "inbound" | "outbound";
  body?: string;
  dateAdded: string;
  messageType?: string;
}

const recentConversations = async (): Promise<any[]> => {
  const url = new URL(`${API}/conversations/search`);
  if (process.env.GHL_LOCATION_ID?.trim()) url.searchParams.set("locationId", process.env.GHL_LOCATION_ID.trim());
  url.searchParams.set("limit", String(CONVERSATIONS_TO_SCAN));
  url.searchParams.set("sort", "desc");
  url.searchParams.set("sortBy", "last_message_date");
  const res = await fetch(url, { headers: headers() });
  if (!res.ok) throw new Error(`GHL conversations search ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data: any = await res.json();
  return Array.isArray(data?.conversations) ? data.conversations : [];
};

/** The chat's DM messages, oldest first. */
const conversationMessages = async (conversationId: string): Promise<GhlMessage[]> => {
  const res = await fetch(`${API}/conversations/${encodeURIComponent(conversationId)}/messages?limit=${HISTORY_MESSAGES}`, { headers: headers() });
  if (!res.ok) throw new Error(`GHL messages ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data: any = await res.json();
  const list: any[] = Array.isArray(data?.messages?.messages) ? data.messages.messages : Array.isArray(data?.messages) ? data.messages : [];
  return list
    .filter((m) => channelOf(m.messageType) && (m.direction === "inbound" || m.direction === "outbound"))
    .sort((a, b) => new Date(a.dateAdded).getTime() - new Date(b.dateAdded).getTime());
};

/**
 * Copies the GHL messages the bot hasn't stored yet into its chat record (customer → user; ours → assistant if the
 * bot already said it, otherwise staff), so the reply takes the whole conversation into account.
 */
const syncHistory = async (contactId: string, channel: string, contactName: string, history: GhlMessage[]) => {
  const conv = await AiConversation.findOne({ contactId }).select("messages").lean();
  const stored = conv?.messages || [];
  const lastStoredAt = stored.reduce((t, m: any) => Math.max(t, m.at ? new Date(m.at).getTime() : 0), 0);
  const storedText = new Set(stored.map((m: any) => String(m.content).trim()));
  const botSaid = new Set(stored.filter((m: any) => m.role === "assistant").map((m: any) => String(m.content).trim()));

  const missing = history
    .filter((m) => (m.body || "").trim() && new Date(m.dateAdded).getTime() > lastStoredAt && !storedText.has(String(m.body).trim()))
    .map((m) => ({
      role: m.direction === "inbound" ? "user" : botSaid.has(String(m.body).trim()) ? "assistant" : "staff",
      content: String(m.body).trim().slice(0, 2000),
      at: new Date(m.dateAdded)
    }));

  await AiConversation.updateOne(
    { contactId },
    {
      $setOnInsert: { stage: "new", aiPaused: false, channel },
      ...(contactName ? { $set: { contactName } } : {}),
      ...(missing.length ? { $push: { messages: { $each: missing, $slice: -120 } } } : {})
    },
    { upsert: true }
  );
  return missing.length;
};

const deliver = async (p: { contactId: string; channel: string; contactName: string; text: string }, r: Awaited<ReturnType<typeof processInboundMessage>>) => {
  if (!r.reply) return false;
  const mode = (process.env.AI_REPLY_MODE || "webhook").toLowerCase();
  if (mode === "api" && hasGhlApi()) return sendSocialReply(p.contactId, p.channel, r.reply);
  return sendReplyToWebhook({
    contactId: p.contactId,
    channel: p.channel,
    contactName: p.contactName,
    reply: r.reply,
    stage: r.stage,
    handoff: r.handoff,
    inboundMessage: p.text,
    bookingId: r.bookingId,
    checkoutUrl: r.checkoutUrl,
    paymentStatus: r.paymentStatus,
    notes: r.notes
  });
};

export const runMissedChatCatchUp = async () => {
  if (process.env.NODE_ENV !== "production" || process.env.AI_CATCH_UP_ON_DEPLOY === "false") return;
  if (!hasGhlApi()) {
    logger.warn("[AI catch-up] skipped — GHL_API_TOKEN missing");
    return;
  }

  // Claim this run atomically: only one catch-up per CATCH_UP_LOCK_MS, whichever process gets here first
  const startedAt = new Date();
  const runId = `deploy-${startedAt.toISOString()}`;
  const claimed = await (SystemSettings as any).findOneAndUpdate(
    { $or: [{ aiCatchUpAt: { $exists: false } }, { aiCatchUpAt: null }, { aiCatchUpAt: { $lt: new Date(startedAt.getTime() - CATCH_UP_LOCK_MS) } }] },
    { $set: { aiCatchUpRun: runId, aiCatchUpAt: startedAt } },
    { new: true }
  );
  if (!claimed) {
    logger.info("[AI catch-up] skipped — another catch-up ran in the last 10 minutes");
    return;
  }

  const summary: string[] = [];
  try {
    const convs = (await recentConversations()).filter((c) => channelOf(c.lastMessageType) && c.contactId).slice(0, DM_CHATS_TO_CHECK);
    const now = Date.now();

    for (const c of convs) {
      const name = String(c.fullName || c.contactName || c.contactId || "").trim();
      const channel = channelOf(c.lastMessageType)!;
      try {
        const history = await conversationMessages(c.id);
        const conv: any = await AiConversation.findOne({ contactId: c.contactId }).select("messages").lean();
        const stored: any[] = conv?.messages || [];
        const storedUser = new Set(stored.filter((m) => m.role === "user").map((m) => String(m.content).trim()));
        const storedOurs = new Set(stored.filter((m) => m.role !== "user").map((m) => String(m.content).trim()));
        const lastStoredUserAt = stored.filter((m) => m.role === "user").reduce((t, m) => Math.max(t, new Date(m.at).getTime()), 0);

        // The customer messages the bot never got: newer than the last one it stored and not stored already.
        // No chat record at all → only the customer's last unanswered messages.
        let waiting: GhlMessage[];
        if (stored.length) {
          waiting = history.filter(
            (m) => m.direction === "inbound" && new Date(m.dateAdded).getTime() > lastStoredUserAt && !storedUser.has(String(m.body || "").trim())
          );
        } else {
          let i = history.length;
          while (i > 0 && history[i - 1].direction === "inbound") i--;
          waiting = history.slice(i);
        }
        // Only real text — a lone "." or emoji isn't something to answer
        waiting = waiting.filter((m) => /[\p{L}\p{N}]/u.test(m.body || ""));
        if (!waiting.length) {
          summary.push(`${name}: nothing missed`);
          continue;
        }
        const first = new Date(waiting[0].dateAdded).getTime();
        const last = new Date(waiting[waiting.length - 1].dateAdded).getTime();
        if (now - last < MIN_AGE_MS) {
          summary.push(`${name}: skipped (just arrived — the webhook is handling it)`);
          continue;
        }
        if (now - last > REPLY_WINDOW_MS) {
          summary.push(`${name}: skipped (older than 23h — Instagram/Facebook won't deliver)`);
          continue;
        }
        // A person already answered after those messages (a reply the bot didn't write) → leave it to them
        const answeredByTeam = history.some(
          (m) => m.direction === "outbound" && new Date(m.dateAdded).getTime() > first && !storedOurs.has(String(m.body || "").trim())
        );
        if (answeredByTeam) {
          summary.push(`${name}: skipped (a team member already replied)`);
          continue;
        }

        const before = history.filter((m) => new Date(m.dateAdded).getTime() < first);
        const added = await syncHistory(c.contactId, channel, name, before);
        const text = waiting.map((m) => String(m.body).trim()).join(" / ");
        const msg = { contactId: c.contactId, channel, contactName: name, text, messageId: waiting[waiting.length - 1].id, late: true };
        const r = await processInboundMessage(msg);
        const delivered = await deliver(msg, r);
        summary.push(`${name}: answered "${text.slice(0, 60)}" → ${r.status}${r.reply ? (delivered ? ", reply sent" : ", reply NOT delivered") : ""} (history +${added})`);
        logger.info("[AI catch-up] handled", { contactId: c.contactId, channel, status: r.status, delivered, reply: r.reply });
      } catch (err: any) {
        summary.push(`${name}: failed — ${err?.message}`);
        logger.error("[AI catch-up] chat failed", { contactId: c.contactId, error: err?.message });
      }
      await sleep(GAP_BETWEEN_CHATS_MS);
    }
  } catch (err: any) {
    logger.error("[AI catch-up] failed", { error: err?.message });
  }
  logger.info(`[AI catch-up] ${runId} done:\n${summary.join("\n") || "nothing waiting"}`);
};

/** Called at every boot: waits a minute (server + database settled), then answers missed DMs in the newest chats. */
export const scheduleMissedChatCatchUp = () => {
  setTimeout(() => void runMissedChatCatchUp().catch((err) => logger.error("[AI catch-up] crashed", { error: err?.message })), START_DELAY_MS);
};
