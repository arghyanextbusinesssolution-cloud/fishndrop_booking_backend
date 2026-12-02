import logger from "../config/logger";
import EnvSetting from "../models/EnvSetting";

/**
 * Admin → Environment: backend variables an admin can fill in from the dashboard.
 *
 * Rule: the server's own .env ALWAYS wins. A value saved in the admin panel is only used for a variable
 * the server does not set. Saved values are copied into process.env, so every part of the code that
 * reads process.env picks them up immediately — no restart needed.
 */

export interface EnvField {
  key: string;
  label: string;
  group: "AI bot & GHL" | "AI links";
  help: string;
  /** Never sent back to the browser in full */
  secret?: boolean;
  /** Allowed values (shown as a dropdown) */
  options?: string[];
  /** Must be an http(s) URL */
  url?: boolean;
}

export const ENV_FIELDS: EnvField[] = [
  {
    key: "AI_REPLY_MODE",
    label: "Reply mode",
    group: "AI bot & GHL",
    help: "api = the bot sends replies through the GHL API (recommended). webhook = replies go to the GHL AI-reply workflow.",
    options: ["api", "webhook", "response"]
  },
  { key: "GHL_API_TOKEN", label: "GHL API token", group: "AI bot & GHL", help: "Private Integration token (conversations + contacts write). Sends Instagram / Facebook replies.", secret: true },
  { key: "GHL_LOCATION_ID", label: "GHL location ID", group: "AI bot & GHL", help: "The Tropica sub-account ID (in the GHL URL after /location/)." },
  { key: "AI_WEBHOOK_SECRET", label: "AI webhook secret", group: "AI bot & GHL", help: "Must match the ?secret= in the GHL workflow's Post Webhook URL.", secret: true },
  { key: "GHL_AI_REPLY_WEBHOOK_URL", label: "GHL AI-reply webhook URL", group: "AI bot & GHL", help: "Only used when Reply mode is 'webhook'.", url: true },
  { key: "GHL_AI_HANDOFF_WEBHOOK_URL", label: "GHL hand-off webhook URL", group: "AI bot & GHL", help: "Alerts the team when a customer asks for a person / callback.", url: true },
  { key: "AI_PUBLIC_SITE_URL", label: "Public website URL", group: "AI bot & GHL", help: "Base of the booking link the bot sends, e.g. https://www.tropica.nyc", url: true },
  { key: "AI_VIRTUAL_TOUR_URL", label: "Virtual tour link", group: "AI links", help: "Sent when a customer asks for a tour. Empty = gallery + live video tour with the team.", url: true },
  { key: "AI_WALKTHROUGH_URL", label: "In-person walkthrough calendar", group: "AI links", help: "Only sent when a customer explicitly asks to visit in person.", url: true },
  { key: "AI_GALLERY_URL", label: "Gallery link", group: "AI links", help: "Sent when a customer asks for photos.", url: true },
  { key: "AI_PARTNERSHIP_URL", label: "Partnerships link", group: "AI links", help: "Sent for sponsorship / vendor collaboration requests.", url: true }
];

const FIELD = new Map(ENV_FIELDS.map((f) => [f.key, f]));

/** Which variables the server set itself (taken once, before any admin value is copied in). */
let serverSet: Set<string> | null = null;
const serverHasIt = (key: string) => {
  if (!serverSet) serverSet = new Set(ENV_FIELDS.filter((f) => process.env[f.key]?.trim()).map((f) => f.key));
  return serverSet.has(key);
};

/** Copies saved admin values into process.env for every variable the server doesn't set. */
export const applyStoredEnv = async (): Promise<void> => {
  try {
    ENV_FIELDS.forEach((f) => serverHasIt(f.key)); // take the snapshot first
    const rows = await EnvSetting.find({ key: { $in: ENV_FIELDS.map((f) => f.key) } }).lean();
    const saved = new Map(rows.map((r) => [r.key, r.value]));
    for (const f of ENV_FIELDS) {
      if (serverHasIt(f.key)) continue;
      const v = saved.get(f.key)?.trim();
      if (v) process.env[f.key] = v;
      else delete process.env[f.key];
    }
    const used = ENV_FIELDS.filter((f) => !serverHasIt(f.key) && saved.get(f.key)?.trim()).map((f) => f.key);
    if (used.length) logger.info(`[Env] Using admin-panel values for: ${used.join(", ")}`);
  } catch (err: any) {
    logger.error("[Env] could not load admin-panel values", { error: err?.message });
  }
};

const mask = (v: string) => (v.length <= 4 ? "••••" : `••••••${v.slice(-4)}`);

/** What the admin page shows. Secrets are masked; the server's own values are never shown in full either. */
export const describeEnv = async () => {
  ENV_FIELDS.forEach((f) => serverHasIt(f.key));
  const rows = await EnvSetting.find({ key: { $in: ENV_FIELDS.map((f) => f.key) } }).lean();
  const saved = new Map(rows.map((r) => [r.key, r]));
  return ENV_FIELDS.map((f) => {
    const row = saved.get(f.key);
    const adminValue = row?.value?.trim() || "";
    const server = serverHasIt(f.key);
    const live = process.env[f.key]?.trim() || "";
    return {
      ...f,
      source: server ? "server" : adminValue ? "admin" : "none",
      // the admin's own value: full for normal fields, masked for secrets
      adminValue: f.secret ? "" : adminValue,
      adminPreview: adminValue ? (f.secret ? mask(adminValue) : adminValue) : "",
      hasAdminValue: Boolean(adminValue),
      // what's in effect right now (server values are always masked)
      livePreview: live ? (server || f.secret ? mask(live) : live) : "",
      updatedAt: row?.updatedAt,
      updatedBy: row?.updatedBy
    };
  });
};

/** Validates and saves admin values. `null` or "" clears a value. Returns field errors, if any. */
export const saveEnv = async (values: Record<string, unknown>, by: string): Promise<Record<string, string>> => {
  const errors: Record<string, string> = {};
  const updates: Array<{ key: string; value: string }> = [];
  for (const [key, raw] of Object.entries(values || {})) {
    const f = FIELD.get(key);
    if (!f) {
      errors[key] = "Not an editable setting";
      continue;
    }
    if (raw !== null && typeof raw !== "string") {
      errors[key] = "Must be text";
      continue;
    }
    const v = (raw || "").trim();
    if (v.length > 4000) errors[key] = "Too long";
    else if (v && f.options && !f.options.includes(v)) errors[key] = `Must be one of: ${f.options.join(", ")}`;
    else if (v && f.url && !/^https?:\/\/[^\s]+$/i.test(v)) errors[key] = "Must be a full link starting with https://";
    else if (/[\r\n]/.test(v)) errors[key] = "Must be a single line";
    else updates.push({ key, value: v });
  }
  if (Object.keys(errors).length) return errors;

  for (const u of updates) {
    if (u.value) await EnvSetting.updateOne({ key: u.key }, { $set: { value: u.value, updatedBy: by } }, { upsert: true });
    else await EnvSetting.deleteOne({ key: u.key });
  }
  await applyStoredEnv();
  // Never log the values themselves
  logger.info(`[Env] ${by} updated admin-panel settings: ${updates.map((u) => `${u.key}${u.value ? "" : " (cleared)"}`).join(", ")}`);
  return {};
};
