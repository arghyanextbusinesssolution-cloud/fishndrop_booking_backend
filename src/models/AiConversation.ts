import { Document, Schema, model } from "mongoose";

/**
 * One social conversation (Instagram / Facebook DM via GHL) handled by the Tropica AI booking assistant.
 * Holds the chat memory, the inquiry details collected so far and the human-handoff state.
 * Bookings themselves stay in the Booking collection — this is only the inquiry.
 */

export type AiInquiryStage =
  | "new"
  | "collecting_details"
  | "availability_checked"
  | "link_shared"
  | "human_required"
  | "closed";

export interface IAiMessage {
  role: "user" | "assistant" | "staff";
  content: string;
  at: Date;
  messageId?: string;
}

export interface IAiInquiry {
  bookingType?: "venue" | "table" | "event" | "unknown";
  date?: string; // YYYY-MM-DD (New York)
  startTime?: string; // HH:MM 24h
  durationHours?: number;
  guests?: number;
  occasion?: string;
  seating?: "seated" | "standing";
  dj?: boolean;
  photographer?: boolean;
  photographerHours?: number;
  intent?: "reservation" | "walkthrough" | "both";
  leadType?: "hot" | "warm" | "future";
  /** Partner catering chosen in the chat: restaurant ids ("jamaican_jerk_house,cooklyn_eats") + dish names. */
  cateringMenu?: string;
  dishes?: string[];
  /** Catering request per dish: people to serve + optional portion style */
  cateringItems?: { name: string; people: number; portion: string }[];
  cateringNotes?: string;
}

/** The chat booking (website checkout link) the AI prepared — held 30 min. */
export interface IAiDraftRef {
  code: string;
  checkoutUrl: string;
  holdExpiresAt: Date;
  total: number;
  deposit: number;
  /** Set when the customer started checkout — the real Booking this chat's payment questions are about. */
  bookingId?: string;
  /** Latest payment status the AI saw ("held", "deposit paid", …) and the one already written to GHL notes. */
  paymentStatus?: string;
  notedStatus?: string;
}

export interface IAiLastCheck {
  kind: "venue" | "table";
  date: string;
  startTime?: string;
  durationHours?: number;
  guests?: number;
  available: boolean;
  summary: string;
  checkedAt: Date;
}

export interface IAiHold {
  bookingId: string;
  ref: string;
  paymentUrl: string;
  expiresAt: Date;
  deposit: number;
  total: number;
  status: "awaiting_payment" | "confirmed" | "expired" | "cancelled" | "paid_needs_review";
}

export interface IAiConversation extends Document {
  contactId: string;
  channel: string; // instagram | facebook | test | other
  contactName?: string;
  contactEmail?: string;
  contactPhone?: string;
  /** Customer refused to share a phone number — the AI stops asking */
  phoneDeclined?: boolean;
  /** Customer typed their full name in this chat (the Instagram profile name doesn't count) */
  nameConfirmed?: boolean;
  /** Customer already said YES to reserving — only waiting for their name */
  pendingReserve?: boolean;
  hold?: IAiHold;
  draft?: IAiDraftRef;
  /** Walkthrough the AI sent to GHL (event "walkthrough_booking"). */
  walkthrough?: { date: string; time: string; requestedAt: Date; status: "requested" | "booked"; appointmentId?: string };
  callback?: {
    phone?: string;
    reason?: string;
    bestTime?: string;
    requestedAt?: Date;
    lastFollowUpAt?: Date;
    status?: "requested" | "chat_only";
  };
  messages: IAiMessage[];
  inquiry: IAiInquiry;
  lastCheck?: IAiLastCheck;
  stage: AiInquiryStage;
  aiPaused: boolean;
  pausedReason?: string;
  pausedAt?: Date;
  pausedBy?: string;
  linkSharedAt?: Date;
  processedMessageIds: string[];
  lastInboundAt?: Date;
  lastReplyAt?: Date;
  /** When the one-time "still there?" follow-up was sent (silence > 5 min after our reply). */
  idleNudgeSentAt?: Date;
  /** Failed follow-up deliveries (retried up to 3 times) */
  idleNudgeAttempts?: number;
  /** Customer + bot messages since the last follow-up went out (next follow-up needs the admin's gap, default 10) */
  msgsSinceNudge?: number;
  createdAt: Date;
  updatedAt: Date;
}

const messageSchema = new Schema<IAiMessage>(
  {
    role: { type: String, enum: ["user", "assistant", "staff"], required: true },
    content: { type: String, required: true },
    at: { type: Date, default: Date.now },
    messageId: { type: String }
  },
  { _id: false }
);

const aiConversationSchema = new Schema<IAiConversation>(
  {
    contactId: { type: String, required: true, unique: true, index: true },
    channel: { type: String, default: "instagram" },
    contactName: { type: String, trim: true },
    contactEmail: { type: String, trim: true, lowercase: true },
    contactPhone: { type: String, trim: true },
    phoneDeclined: Boolean,
    nameConfirmed: Boolean,
    pendingReserve: Boolean,
    hold: {
      bookingId: String,
      ref: String,
      paymentUrl: String,
      expiresAt: Date,
      deposit: Number,
      total: Number,
      status: { type: String, enum: ["awaiting_payment", "confirmed", "expired", "cancelled", "paid_needs_review"] }
    },
    draft: {
      code: String,
      checkoutUrl: String,
      holdExpiresAt: Date,
      total: Number,
      deposit: Number,
      bookingId: String,
      paymentStatus: String,
      notedStatus: String
    },
    walkthrough: {
      date: String,
      time: String,
      requestedAt: Date,
      status: { type: String, enum: ["requested", "booked"] },
      appointmentId: String
    },
    callback: {
      phone: String,
      reason: String,
      bestTime: String,
      requestedAt: Date,
      lastFollowUpAt: Date,
      status: { type: String, enum: ["requested", "chat_only"] }
    },
    messages: { type: [messageSchema], default: [] },
    inquiry: {
      bookingType: { type: String, enum: ["venue", "table", "event", "unknown"] },
      date: String,
      startTime: String,
      durationHours: Number,
      guests: Number,
      occasion: String,
      seating: { type: String, enum: ["seated", "standing"] },
      dj: Boolean,
      photographer: Boolean,
      photographerHours: Number,
      intent: { type: String, enum: ["reservation", "walkthrough", "both"] },
      leadType: { type: String, enum: ["hot", "warm", "future"] },
      cateringMenu: String,
      dishes: [String],
      cateringItems: [{ _id: false, name: String, people: Number, portion: String }],
      cateringNotes: String
    },
    lastCheck: {
      kind: { type: String, enum: ["venue", "table"] },
      date: String,
      startTime: String,
      durationHours: Number,
      guests: Number,
      available: Boolean,
      summary: String,
      checkedAt: Date
    },
    stage: {
      type: String,
      enum: ["new", "collecting_details", "availability_checked", "link_shared", "human_required", "closed"],
      default: "new"
    },
    aiPaused: { type: Boolean, default: false },
    pausedReason: String,
    pausedAt: Date,
    pausedBy: String,
    linkSharedAt: Date,
    processedMessageIds: { type: [String], default: [] },
    lastInboundAt: Date,
    lastReplyAt: Date,
    idleNudgeSentAt: Date,
    idleNudgeAttempts: Number,
    msgsSinceNudge: Number
  },
  { timestamps: true }
);

aiConversationSchema.index({ updatedAt: -1 });

export default model<IAiConversation>("AiConversation", aiConversationSchema);
