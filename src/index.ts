import "./config/loadEnv";
// Must load before any model: records before/after of staff changes for the audit log
import "./audit/register";
import auditMiddleware from "./audit/middleware";
import compression from "compression";
import cors, { CorsOptions } from "cors";
import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import morgan from "morgan";
import mongoose from "mongoose";
import connectDB from "./config/db";
import { applyStoredEnv } from "./services/runtimeEnv";
import logger from "./config/logger";
import errorMiddleware from "./middleware/error.middleware";
import timeoutMiddleware from "./middleware/timeout.middleware";
import adminRoutes from "./routes/admin.routes";
import authRoutes from "./routes/auth.routes";
import bookingRoutes from "./routes/booking.routes";
import paymentRoutes from "./routes/payment.routes";
import webhookRoutes from "./routes/webhook.routes";
import financialsRoutes from "./routes/financials.routes";
import blogRoutes from "./routes/blog.routes";
import galleryRoutes from "./routes/gallery.routes";
import eventRoutes from "./routes/event.routes";
import ticketRoutes from "./routes/ticket.routes";
import checkinRoutes from "./routes/checkin.routes";
import guestPassRoutes from "./routes/guestPass.routes";
import placesRoutes from "./routes/places.routes";
import aiRoutes from "./routes/ai.routes";
import inquiryRoutes from "./routes/inquiry.routes";
import marketplaceRoutes from "./routes/marketplace.routes";
import marketplaceAdminRoutes from "./routes/marketplaceAdmin.routes";
import vendorRoutes from "./routes/vendors.routes";
import vendorAdminRoutes from "./routes/vendorsAdmin.routes";
import Booking from "./models/Booking";
import SlotLock from "./models/SlotLock";
import { sendRemainingBalanceReminderViaEmailJS, sendRemainingBalanceCancellationViaEmailJS } from "./utils/email.utils";
import { startReminderCron } from "./cron/reminderCron";

const app = express();
app.set("trust proxy", 1);
const isProduction = process.env.NODE_ENV === "production";

if (!process.env.STRIPE_SECRET_KEY?.trim() && !process.env.STRIPE_SECRET?.trim() && !process.env.STRIPE_API_KEY?.trim()) {
  logger.warn(
    "Stripe secret key missing from env after loadEnv. Use a real sk_test_ secret from the Stripe Dashboard in backend/.env (documentation placeholder keys do not work)."
  );
}

void connectDB();
// Admin → Environment values fill in anything the server's .env leaves empty (queries wait for the DB connection)
void applyStoredEnv();

app.use(
  helmet({
    contentSecurityPolicy: true,
    crossOriginEmbedderPolicy: true,
    hsts: { maxAge: 31536000, includeSubDomains: true },
    noSniff: true,
    xssFilter: true
  } as never)
);

const parsedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const allowedOrigins =
  parsedOrigins.length > 0
    ? parsedOrigins
    : [
      "http://localhost:3000",
      "http://localhost:3001",
      "https://fishndrop.nextbusinesssolution.com",
      "https://tropica.nyc",
      "https://www.tropica.nyc",
    ];

const corsOptions: CorsOptions = {
  origin: allowedOrigins,
  methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
  credentials: true
};

app.use(cors(corsOptions));
app.options(/.*/, cors(corsOptions));
app.use(compression());

app.use(
  morgan(isProduction ? "combined" : "dev", {
    stream: {
      write: (message: string) => {
        logger.info(message.trim());
      }
    }
  })
);

const globalRateLimiter = rateLimit({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 900000),
  max: Number(process.env.RATE_LIMIT_MAX || 100),
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many requests, please try again later" }
});

app.use((req, res, next) => {
  logger.info(`[REQUEST] ${req.method} ${req.url}`);
  next();
});

// Audit trail: who created / changed / deleted what (staff + webhooks) → Admin → Audit Log
app.use(auditMiddleware);

// AI booking assistant (GHL DMs) — own rate limit + body parser, so it sits before the global limiter
app.use("/api/ai", aiRoutes);

app.use(globalRateLimiter);
app.use(timeoutMiddleware);

// Google Search Console / domain ownership verification
app.get("/google33dab4718070a60a.html", (req, res) => {
  res.type("text/html").send("google-site-verification: google33dab4718070a60a.html");
});

app.get("/api/health", (req, res) => {
  const isDbConnected = mongoose.connection.readyState === 1;
  res.status(isDbConnected ? 200 : 503).json({
    status: isDbConnected ? "ok" : "degraded",
    database: isDbConnected ? "connected" : "disconnected",
    timestamp: new Date().toISOString(),
    env: process.env.NODE_ENV || "development"
  });
});

// Payment routes registered before global body-parser to allow webhook raw body handling
app.use("/api/payments", paymentRoutes);

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: false, limit: "10mb" }));

app.use("/api/auth", authRoutes);
app.use("/api/bookings", bookingRoutes);
app.use("/api/inquiries", inquiryRoutes); // homepage assistant bubble → GHL lead
app.use("/bookings", bookingRoutes);
app.use("/api/admin/financials", financialsRoutes);
app.use("/api/admin/marketplace", marketplaceAdminRoutes);
app.use("/api/admin/vendors", vendorAdminRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/blog", blogRoutes);
app.use("/api/gallery", galleryRoutes);
app.use("/api/events", eventRoutes);
app.use("/api/tickets", ticketRoutes);
app.use("/api/check-in", checkinRoutes);
app.use("/api/invitations", guestPassRoutes);
app.use("/api/places", placesRoutes);
app.use("/api/marketplace", marketplaceRoutes);
app.use("/api/vendors", vendorRoutes);
app.use("/api/webhooks", webhookRoutes);

app.use((req, res) => {
  logger.warn(`[404] ${req.method} ${req.url}`);
  res.status(404).json({ success: false, message: "Route not found" });
});


app.use(errorMiddleware);

const port = Number(process.env.PORT || 5000);
app.listen(port, () => {
  logger.info(`Server started on port ${port} - RESTART_VERIFIED_QUOTE_WEBHOOK`);
  logger.info("Custom Cake feature loaded successfully");
});

// Background job to review remaining payment balances for private events (via node-cron).
startReminderCron();


process.on("unhandledRejection", (reason) => {
  logger.error("Unhandled promise rejection", { reason });
  process.exit(1);
});

process.on("uncaughtException", (error) => {
  logger.error("Uncaught exception", { error });
  process.exit(1);
});
