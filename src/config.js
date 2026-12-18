import { config } from "dotenv";
import { resolve } from "node:path";

export const NODE_ENV = process.env.NODE_ENV ?? "development";
config({ path: resolve(`.env.${NODE_ENV}`) });

const int = (value, fallback) => {
  const n = parseInt(value ?? "", 10);
  return Number.isNaN(n) ? fallback : n;
};
const bool = (value, fallback) =>
  value === undefined || value === "" ? fallback : value === "true";

// Application
export const PORT = int(process.env.PORT, 3000);
export const APP_NAME = process.env.APP_NAME ?? "Newlife Pharmacy";
export const CORS_ORIGINS = (
  process.env.CORS_ORIGINS ?? "http://localhost:5173,http://localhost:3001"
)
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

// Database
export const DB_URI =
  process.env.DB_URI ??
  (NODE_ENV === "test"
    ? "mongodb://127.0.0.1:27017/newlife_pharmacy_test?replicaSet=rs0"
    : "mongodb://127.0.0.1:27017/newlife_pharmacy?replicaSet=rs0");

// Security Secrets
export const SESSION_SECRET =
  process.env.SESSION_SECRET ??
  (NODE_ENV === "test" ? "test-session-secret-newlife-pharmacy-only" : undefined);

// Session / OTP / Login Protection
export const SESSION_TTL_MINUTES = int(process.env.SESSION_TTL_MINUTES, 480);
export const SESSION_IDLE_TIMEOUT_MINUTES = int(
  process.env.SESSION_IDLE_TIMEOUT_MINUTES,
  0,
);
export const OTP_EXPIRES_IN = int(process.env.OTP_EXPIRES_IN, 300);
export const OTP_MAX_ATTEMPTS = int(process.env.OTP_MAX_ATTEMPTS, 5);
export const OTP_MAX_RESENDS = int(process.env.OTP_MAX_RESENDS, 3);
export const OTP_RESEND_COOLDOWN = int(process.env.OTP_RESEND_COOLDOWN, 60);
export const MAX_LOGIN_ATTEMPTS = int(process.env.MAX_LOGIN_ATTEMPTS, 5);
export const LOGIN_LOCK_MINUTES = int(process.env.LOGIN_LOCK_MINUTES, 15);
export const DEFAULT_MFA_ENABLED = bool(process.env.DEFAULT_MFA_ENABLED, false);

// Mail
export const SMTP_HOST = process.env.SMTP_HOST;
export const SMTP_PORT = int(process.env.SMTP_PORT, 587);
export const SMTP_SECURE = bool(process.env.SMTP_SECURE, false);
export const SMTP_USER = process.env.SMTP_USER;
export const SMTP_PASSWORD = process.env.SMTP_PASSWORD;
export const MAIL_FROM =
  process.env.MAIL_FROM ?? `${APP_NAME} <no-reply@localhost>`;

// Business Defaults
export const BUSINESS_TIMEZONE =
  process.env.BUSINESS_TIMEZONE ?? "Africa/Cairo";
export const WEEK_START_DAY = int(process.env.WEEK_START_DAY, 6);
export const BUSINESS_NAME = process.env.BUSINESS_NAME ?? APP_NAME;
export const BUSINESS_LOGO_PATH = process.env.BUSINESS_LOGO_PATH;
export const CURRENCY = process.env.CURRENCY ?? "EGP";
export const DEFAULT_LANGUAGE = process.env.DEFAULT_LANGUAGE ?? "ar";
export const DEFAULT_THEME = process.env.DEFAULT_THEME ?? "system";
export const SUBSCRIPTION_GRACE_DAYS = int(
  process.env.SUBSCRIPTION_GRACE_DAYS,
  7,
);

// Uploads
export const UPLOAD_DIR =
  process.env.UPLOAD_DIR ?? (NODE_ENV === "test" ? "./storage-test" : "./storage");
export const MAX_UPLOAD_MB = int(
  process.env.MAX_UPLOAD_MB ?? process.env.MAX_RECEIPT_MB,
  10,
);
export const RATE_LIMIT_ENABLED = bool(
  process.env.RATE_LIMIT_ENABLED,
  NODE_ENV !== "test",
);

// AI OCR & Pharmacy Assistant Providers
export const OCR_PROVIDER = process.env.OCR_PROVIDER ?? "gemini";
export const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
export const GEMINI_MODEL = process.env.GEMINI_MODEL ?? "gemini-3.8-flash";
export const AI_ASSISTANT_PROVIDER =
  process.env.AI_ASSISTANT_PROVIDER ?? "gemini";
// Dedicated interactive chat model (decoupled from slow OCR GEMINI_MODEL such as gemini-4-hydrogen)
export const AI_ASSISTANT_MODEL =
  process.env.AI_ASSISTANT_MODEL || "gemini-3.5-flash-lite";
export const AI_ASSISTANT_FALLBACK_MODEL =
  process.env.AI_ASSISTANT_FALLBACK_MODEL ||
  (AI_ASSISTANT_MODEL === "gemini-3.1-flash-lite"
    ? "gemini-3.5-flash-lite"
    : "gemini-3.1-flash-lite");
// Overall request budget across all AI rounds + tool calls (default 30s)
export const AI_ASSISTANT_TOTAL_TIMEOUT_MS = int(
  process.env.AI_ASSISTANT_TOTAL_TIMEOUT_MS ?? process.env.AI_ASSISTANT_TIMEOUT_MS,
  30000,
);
// Per-provider-call cap (clamped to remaining total budget; default 15s)
export const AI_ASSISTANT_CALL_TIMEOUT_MS = int(
  process.env.AI_ASSISTANT_CALL_TIMEOUT_MS,
  15000,
);
// Backward-compatible alias
export const AI_ASSISTANT_TIMEOUT_MS = AI_ASSISTANT_CALL_TIMEOUT_MS;
// Max MongoDB execution time for AI assistant tool queries (default 8s)
export const AI_ASSISTANT_DB_TIMEOUT_MS = int(
  process.env.AI_ASSISTANT_DB_TIMEOUT_MS,
  8000,
);
// Thinking level for Gemini 3.x models ("MINIMAL" keeps tool-calling fast; set "OFF" to omit thinkingConfig)
export const AI_ASSISTANT_THINKING_LEVEL =
  process.env.AI_ASSISTANT_THINKING_LEVEL ?? "MINIMAL";
// Optional legacy numeric thinkingBudget (only applied if explicitly configured in env)
export const AI_ASSISTANT_THINKING_BUDGET =
  process.env.AI_ASSISTANT_THINKING_BUDGET !== undefined &&
  process.env.AI_ASSISTANT_THINKING_BUDGET !== ""
    ? int(process.env.AI_ASSISTANT_THINKING_BUDGET, null)
    : null;
export const AI_ASSISTANT_MAX_HISTORY_MESSAGES = int(
  process.env.AI_ASSISTANT_MAX_HISTORY_MESSAGES,
  10,
);
export const AI_ASSISTANT_MAX_TOOL_ROUNDS = int(
  process.env.AI_ASSISTANT_MAX_TOOL_ROUNDS,
  3,
);

// WhatsApp Business Cloud API (Platform-level + Meta Embedded Signup & Webhooks)
// TEMPORARILY DISABLED pending Meta Business Verification and required business documents.
// All WhatsApp routes, Meta API calls, webhooks, and scheduled digests are safely gated
// behind `WHATSAPP_ENABLED` (default: false). Set `WHATSAPP_ENABLED=true` in `.env`
// (and `NEXT_PUBLIC_WHATSAPP_ENABLED=true` in the frontend) to reactivate everything.
export const WHATSAPP_ENABLED = bool(process.env.WHATSAPP_ENABLED, false);
export const isWhatsappEnabled = () => bool(process.env.WHATSAPP_ENABLED, false);

export const WHATSAPP_PROVIDER = process.env.WHATSAPP_PROVIDER ?? "meta";
export const WHATSAPP_API_TOKEN = process.env.WHATSAPP_API_TOKEN;
export const WHATSAPP_PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID;
export const WHATSAPP_API_VERSION = process.env.WHATSAPP_API_VERSION ?? "v21.0";
export const WHATSAPP_APP_ID = process.env.WHATSAPP_APP_ID ?? "";
export const WHATSAPP_APP_SECRET = process.env.WHATSAPP_APP_SECRET ?? "";
export const WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID =
  process.env.WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID ?? "";
export const WHATSAPP_WEBHOOK_VERIFY_TOKEN =
  process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN ?? "";
export const WHATSAPP_ENCRYPTION_KEY =
  process.env.WHATSAPP_ENCRYPTION_KEY ?? "";

// Background Scheduler
export const SCHEDULER_ENABLED = bool(
  process.env.SCHEDULER_ENABLED,
  NODE_ENV !== "test",
);

// Branch Geofencing & Location Access Control
export const GEOFENCE_MIN_RADIUS_METERS = int(
  process.env.GEOFENCE_MIN_RADIUS_METERS,
  10,
);
export const GEOFENCE_MAX_RADIUS_METERS = int(
  process.env.GEOFENCE_MAX_RADIUS_METERS,
  5000,
);
export const GEOFENCE_DEFAULT_RADIUS_METERS = int(
  process.env.GEOFENCE_DEFAULT_RADIUS_METERS,
  100,
);
export const GEOFENCE_MAX_LOCATION_AGE_SECONDS = int(
  process.env.GEOFENCE_MAX_LOCATION_AGE_SECONDS,
  300,
);
export const GEOFENCE_MAX_ACCURACY_METERS = int(
  process.env.GEOFENCE_MAX_ACCURACY_METERS,
  200,
);
// Hard ceiling for completely unusable city/ISP-level readings (default 5 km).
// Coordinates inside the configured branch radius are allowed even when accuracy > 200m,
// as long as accuracy does not exceed this hard ceiling.
export const GEOFENCE_HARD_MAX_ACCURACY_METERS = int(
  process.env.GEOFENCE_HARD_MAX_ACCURACY_METERS,
  5000,
);
export const GEOFENCE_FUTURE_SKEW_SECONDS = int(
  process.env.GEOFENCE_FUTURE_SKEW_SECONDS,
  60,
);

// Seed (Super Admin)
export const SUPER_ADMIN_NAME =
  process.env.SUPER_ADMIN_NAME ?? process.env.ADMIN_NAME ?? "Platform Super Admin";
export const SUPER_ADMIN_EMAIL =
  process.env.SUPER_ADMIN_EMAIL ?? process.env.ADMIN_EMAIL;
export const SUPER_ADMIN_PASSWORD =
  process.env.SUPER_ADMIN_PASSWORD ?? process.env.ADMIN_PASSWORD;

/** Fails fast at start-up when required secrets or production origins are missing. */
export const assertConfig = () => {
  if (!SESSION_SECRET) {
    throw new Error("Missing required environment variable: SESSION_SECRET");
  }
  if (NODE_ENV === "production") {
    if (SESSION_SECRET.length < 32) {
      throw new Error(
        "SESSION_SECRET must be at least 32 characters in production",
      );
    }
    if (!process.env.CORS_ORIGINS || CORS_ORIGINS.length === 0) {
      throw new Error(
        "Missing required environment variable in production: CORS_ORIGINS",
      );
    }
    if (CORS_ORIGINS.some((o) => /localhost|127\.0\.0\.1/i.test(o))) {
      console.warn(
        "[Config Warning] CORS_ORIGINS contains localhost in production; remove localhost before public launch.",
      );
    }
  }
};
