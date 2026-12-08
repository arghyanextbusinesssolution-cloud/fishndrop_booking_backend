import logger from "../config/logger";
import AiConversation from "../models/AiConversation";
import SystemSettings from "../models/SystemSettings";
import { processInboundMessage } from "./assistant.service";
import { hasGhlApi, sendReplyToWebhook, sendSocialReply } from "./ghlMessaging";

/**
 * Catch-up after a deploy: answers Instagram / Facebook DMs that never reached the bot (e.g. GHL's webhook was
 * blocked) and are still waiting for a reply.
 *
 * - Reads the newest CHATS_TO_CHECK conversations straight from GHL (our database doesn't have the missed messages).
 * - Only chats where the CUSTOMER wrote last (nobody answered yet), on Instagram or Facebook, inside Meta's 24-hour
 *   reply window. A chat a team member already answered is left alone; a chat a team member took over stays silent.
 * - Loads the chat's GHL history into the bot first, so it replies with the full context.
 * - Runs ONCE per CATCH_UP_RUN, only on the live server (NODE_ENV=production). To run it again after a later
 *   push, change CATCH_UP_RUN. Turn it off with AI_CATCH_UP_ON_DEPLOY=false.
 */

/** Change this value in a later push to run the catch-up again on that deploy. */
const CATCH_UP_RUN = "2026-12-09";
const CHATS_TO_CHECK = 20;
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
  url.searchParams.set("limit", String(CHATS_TO_CHECK));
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
  const botSaid = new Set(stored.filter((m: any) => m.role === "assistant").map((m: any) => String(m.content).trim()));

  const missing = history
    .filter((m) => (m.body || "").trim() && new Date(m.dateAdded).getTime() > lastStoredAt)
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

  // Claim this run atomically: one server, once per CATCH_UP_RUN, never again after a restart
  const claimed = await (SystemSettings as any).findOneAndUpdate(
    { aiCatchUpRun: { $ne: CATCH_UP_RUN } },
    { $set: { aiCatchUpRun: CATCH_UP_RUN, aiCatchUpAt: new Date() } },
    { new: true }
  );
  if (!claimed) return;

  const summary: string[] = [];
  try {
    const convs = await recentConversations();
    const now = Date.now();

    for (const c of convs) {
      const name = String(c.fullName || c.contactName || c.contactId || "").trim();
      const channel = channelOf(c.lastMessageType);
      if (!channel || !c.contactId) continue; // calls, emails, SMS — not the DM bot's job
      if (c.lastMessageDirection !== "inbound") continue; // someone already answered
      if (now - Number(c.lastMessageDate || 0) > REPLY_WINDOW_MS) {
        summary.push(`${name}: skipped (older than 23h — Instagram/Facebook won't deliver)`);
        continue;
      }

      try {
        const history = await conversationMessages(c.id);
        // The customer's unanswered messages = everything after our last reply
        let i = history.length;
        while (i > 0 && history[i - 1].direction === "inbound") i--;
        const waiting = history.slice(i);
        const text = waiting.map((m) => (m.body || "").trim()).filter(Boolean).join("\n");
        if (!waiting.length || !text) {
          summary.push(`${name}: skipped (photo/sticker only — needs a person)`);
          continue;
        }

        const added = await syncHistory(c.contactId, channel, name, history.slice(0, i));
        const msg = { contactId: c.contactId, channel, contactName: name, text, messageId: waiting[waiting.length - 1].id, late: true };
        const r = await processInboundMessage(msg);
        const delivered = await deliver(msg, r);
        summary.push(`${name}: ${r.status}${r.reply ? (delivered ? " — reply sent" : " — reply NOT delivered") : ""} (history +${added})`);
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
  logger.info(`[AI catch-up] ${CATCH_UP_RUN} done:\n${summary.join("\n") || "nothing waiting"}`);
};

/** Called once at boot: waits a minute (server + database settled), then runs the catch-up if it hasn't run yet. */
export const scheduleMissedChatCatchUp = () => {
  setTimeout(() => void runMissedChatCatchUp().catch((err) => logger.error("[AI catch-up] crashed", { error: err?.message })), START_DELAY_MS);
};
