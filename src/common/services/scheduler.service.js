// Cluster-safe periodic scheduler:
// 1. Subscription expiration reminders at 10, 5, and 1 days (tenant timezone, owner-only, exactly-once)
// 2. Scheduled WhatsApp dead-stock digests
// 3. Extensible 5-minute attendance monitoring hook (registered by shift attendance service)
import os from "node:os";
import { DateTime } from "luxon";
import {
  NotificationTypeEnum,
  SubscriptionStatusEnum,
  WhatsappFrequencyEnum,
} from "../enum/index.js";
import { BUSINESS_TIMEZONE, isWhatsappEnabled } from "../../config.js";
import {
  NotificationSettingModel,
  SchedulerLockModel,
  SettingModel,
  SubscriptionModel,
} from "../../DB/models/index.js";
import { notifyOwner } from "./notification.service.js";
import {
  dispatchPlatformSubscriptionWhatsappAlert,
  sendDeadStockDigest,
} from "../../modules/whatsapp/whatsapp.service.js";
import {
  recoverStaleForecasts,
  runScheduledForecastRefresh,
} from "../../modules/inventory/forecasting.service.js";
import { purgeExpiredPrescriptionImages } from "../../modules/prescription/prescription.service.js";

export const SUBSCRIPTION_REMINDER_INTERVALS = [10, 5, 1, 0];
const WORKER_ID = `${os.hostname()}:${process.pid}`;

/**
 * Pure calendar-day difference in the tenant's timezone so midnight boundaries
 * match the pharmacy's local clock rather than UTC.
 */
export const computeRemainingSubscriptionDays = (
  expiresAt,
  timezone = BUSINESS_TIMEZONE,
  now = new Date(),
) => {
  const tz = timezone || BUSINESS_TIMEZONE;
  const nowDay = DateTime.fromJSDate(new Date(now), { zone: tz }).startOf("day");
  const expDay = DateTime.fromJSDate(new Date(expiresAt), { zone: tz }).startOf("day");
  return Math.round(expDay.diff(nowDay, "days").days);
};

/**
 * Picks the exact reminder interval (10, 5, 1, or 0 for on-expiration) that is due
 * and has NOT yet been sent for this subscription's current `expiresAt`.
 * Returns `null` if already sent or more than 10 days remain.
 */
export const resolveSubscriptionReminderInterval = (
  remainingDays,
  sentReminderIntervals = [],
  expiresAt,
) => {
  if (remainingDays > 10) return null;

  let dueInterval = null;
  if (remainingDays <= 0) dueInterval = 0;
  else if (remainingDays <= 1) dueInterval = 1;
  else if (remainingDays <= 5) dueInterval = 5;
  else if (remainingDays <= 10) dueInterval = 10;

  if (dueInterval === null) return null;

  const expTime = new Date(expiresAt).getTime();
  const alreadySent = (sentReminderIntervals || []).some(
    (r) =>
      r.intervalDays === dueInterval &&
      Math.abs(new Date(r.forExpiresAt).getTime() - expTime) < 60_000,
  );
  return alreadySent ? null : dueInterval;
};

/**
 * Atomic MongoDB lease so PM2 cluster workers do not duplicate scheduled runs.
 */
export const acquireSchedulerLock = async (jobKey, ttlMs) => {
  const now = new Date();
  const lockedUntil = new Date(now.getTime() + ttlMs);
  try {
    const doc = await SchedulerLockModel.findOneAndUpdate(
      {
        jobKey,
        $or: [{ lockedUntil: { $lte: now } }, { lockedBy: WORKER_ID }],
      },
      {
        $set: { lockedBy: WORKER_ID, lockedUntil, lastRunAt: now },
      },
      { upsert: true, new: true },
    );
    return Boolean(doc && doc.lockedBy === WORKER_ID);
  } catch (e) {
    if (e.code === 11000) return false;
    console.error(`Scheduler lock (${jobKey}) error:`, e.message);
    return false;
  }
};

export const checkSubscriptionExpirations = async (now = new Date()) => {
  // Query 2 days back (for on-expiration intervalDays=0) through 12 days ahead (timezone-safe for 10d)
  const pastWindow = new Date(now.getTime() - 2 * 86_400_000);
  const horizon = new Date(now.getTime() + 12 * 86_400_000);

  // Exclude manually suspended subscriptions
  const candidates = await SubscriptionModel.find({
    status: {
      $in: [
        SubscriptionStatusEnum.ACTIVE,
        SubscriptionStatusEnum.GRACE_PERIOD,
        SubscriptionStatusEnum.EXPIRED,
      ],
    },
    expiresAt: { $gte: pastWindow, $lte: horizon },
  });

  if (!candidates.length) return { sent: 0 };

  const ownerIds = [...new Set(candidates.map((s) => String(s.ownerId)))];
  const tenantSettings = await SettingModel.find({
    scope: "tenant",
    ownerId: { $in: ownerIds },
  })
    .select("ownerId timezone businessName")
    .lean();
  const tzMap = new Map(
    tenantSettings.map((s) => [String(s.ownerId), s.timezone || BUSINESS_TIMEZONE]),
  );
  const nameMap = new Map(
    tenantSettings.map((s) => [String(s.ownerId), s.businessName?.trim() || ""]),
  );

  let sent = 0;
  for (const sub of candidates) {
    const tz = tzMap.get(String(sub.ownerId)) || BUSINESS_TIMEZONE;
    const pharmacyName = nameMap.get(String(sub.ownerId)) || "";
    const remainingDays = computeRemainingSubscriptionDays(sub.expiresAt, tz, now);
    const intervalDays = resolveSubscriptionReminderInterval(
      remainingDays,
      sub.sentReminderIntervals,
      sub.expiresAt,
    );
    if (intervalDays === null) continue;

    const expDateStr = DateTime.fromJSDate(new Date(sub.expiresAt), {
      zone: tz,
    }).toISODate();
    const planName = sub.planSnapshot?.name || "Pharmacy Plan";
    const isExpiredNow = intervalDays === 0;
    const severity = isExpiredNow || intervalDays === 1 ? "critical" : "warning";
    const alertKey = isExpiredNow
      ? `sub_expired:${sub._id}:${expDateStr}`
      : `sub_expiring:${sub._id}:${intervalDays}d:${expDateStr}`;

    // Atomically claim this interval before dispatching to eliminate race duplicates
    const claimed = await SubscriptionModel.findOneAndUpdate(
      {
        _id: sub._id,
        status: { $ne: SubscriptionStatusEnum.SUSPENDED },
        expiresAt: sub.expiresAt,
        sentReminderIntervals: {
          $not: {
            $elemMatch: {
              intervalDays,
              forExpiresAt: sub.expiresAt,
            },
          },
        },
      },
      {
        $set: { notifiedExpiringAt: now },
        $push: {
          sentReminderIntervals: {
            intervalDays,
            forExpiresAt: sub.expiresAt,
            sentAt: now,
          },
        },
      },
      { new: true },
    );

    if (!claimed) continue;

    await notifyOwner({
      ownerId: sub.ownerId,
      type: isExpiredNow
        ? NotificationTypeEnum.SUBSCRIPTION_EXPIRED
        : NotificationTypeEnum.SUBSCRIPTION_EXPIRING,
      preferenceKey: "subscriptionAlerts",
      alertKey,
      title: isExpiredNow
        ? `${pharmacyName ? `[${pharmacyName}] ` : ""}Subscription Expired — ${planName}`
        : `${pharmacyName ? `[${pharmacyName}] ` : ""}Subscription Expiring in ${remainingDays} Day(s) — ${planName}`,
      titleAr: isExpiredNow
        ? `${pharmacyName ? `[${pharmacyName}] ` : ""}انتهى اشتراكك — ${planName}`
        : `${pharmacyName ? `[${pharmacyName}] ` : ""}تنبيه: اشتراكك (${planName}) ينتهي خلال ${remainingDays} يوم`,
      message: isExpiredNow
        ? `${pharmacyName ? `${pharmacyName}: ` : ""}Your "${planName}" subscription expired on ${expDateStr}. Please contact Platform Administration or submit a renewal request from your Subscription page to avoid service disruption.`
        : `${pharmacyName ? `${pharmacyName}: ` : ""}Your "${planName}" subscription expires on ${expDateStr} (${remainingDays} day(s) remaining). Please contact Platform Administration to renew your subscription before service interruption.`,
      messageAr: isExpiredNow
        ? `${pharmacyName ? `${pharmacyName}: ` : ""}انتهى اشتراكك في باقة "${planName}" بتاريخ ${expDateStr}. يرجى التواصل مع إدارة المنصة أو تقديم طلب تجديد من صفحة الاشتراك لتجنب توقف الخدمة.`
        : `${pharmacyName ? `${pharmacyName}: ` : ""}اشتراكك في باقة "${planName}" ينتهي بتاريخ ${expDateStr} (المتبقي ${remainingDays} يوم). يرجى التواصل مع إدارة المنصة لتجديد الاشتراك قبل توقف الخدمة.`,
      severity,
      actionUrl: "/owner/subscription",
      metadata: {
        pharmacyName,
        planName,
        expirationDate: expDateStr,
        remainingDays,
        intervalDays,
      },
      entityType: "subscription",
      entityId: sub._id,
    });
    // Platform-level subscription expiration WhatsApp alert (skipped while WHATSAPP_ENABLED=false;
    // in-app `notifyOwner` alerts above remain fully active)
    if (isWhatsappEnabled()) {
      await dispatchPlatformSubscriptionWhatsappAlert({
        ownerId: sub.ownerId,
        pharmacyName,
        planName,
        expirationDate: expDateStr,
        remainingDays,
        isExpired: isExpiredNow,
        alertKey,
      }).catch(() => {});
    }
    sent += 1;
  }

  return { sent };
};

let hourlyRunning = false;

export const runScheduledChecks = async () => {
  if (hourlyRunning) return;
  hourlyRunning = true;
  try {
    const locked = await acquireSchedulerLock("hourly_subscriptions", 50 * 60 * 1000);
    if (!locked) return;

    await checkSubscriptionExpirations(new Date()).catch((e) =>
      console.error("Subscription expiration check failed:", e.message),
    );

    // Scheduled WhatsApp dead-stock digests (TEMPORARILY DISABLED when WHATSAPP_ENABLED=false
    // pending Meta Business Verification so background jobs never retry Meta requests)
    if (isWhatsappEnabled()) {
      try {
        const waSettings = await NotificationSettingModel.find({
          whatsappEnabled: true,
          whatsappDeadStockEnabled: true,
          whatsappPhone: { $exists: true, $ne: "" },
        }).lean();

        for (const ns of waSettings) {
          const minGapMs =
            ns.whatsappFrequency === WhatsappFrequencyEnum.DAILY
              ? 23 * 3600_000
              : 6.5 * 86_400_000;
          const last = ns.lastWhatsappDeadStockSentAt
            ? new Date(ns.lastWhatsappDeadStockSentAt).getTime()
            : 0;
          if (Date.now() - last >= minGapMs) {
            await sendDeadStockDigest({ ownerId: ns.ownerId, _id: ns.ownerId }).catch(
              () => {},
            );
          }
        }
      } catch (e) {
        console.error("Scheduled WhatsApp dead-stock digest failed:", e.message);
      }
    }

    // Always recover any stale forecasts from failed/interrupted post-transaction runs
    await recoverStaleForecasts().catch((e) =>
      console.error("Stale forecast recovery failed:", e.message),
    );

    // Full periodic forecast recalculation every 6 hours (cluster-locked)
    const forecastLocked = await acquireSchedulerLock(
      "forecast_6h_refresh",
      5.5 * 60 * 60 * 1000,
    );
    if (forecastLocked) {
      await runScheduledForecastRefresh().catch((e) =>
        console.error("Scheduled 6h forecast refresh failed:", e.message),
      );
    }

    // Daily 30-day prescription image & sensitive identifying data retention purge (cluster-locked)
    const rxPurgeLocked = await acquireSchedulerLock(
      "prescription_retention_daily_purge",
      23 * 60 * 60 * 1000,
    );
    if (rxPurgeLocked) {
      await purgeExpiredPrescriptionImages(new Date()).catch((e) =>
        console.error("Prescription retention purge failed:", e.message),
      );
    }
  } finally {
    hourlyRunning = false;
  }
};

const fastTasks = [];
export const registerFastScheduledTask = (fn) => {
  if (typeof fn === "function") fastTasks.push(fn);
};

export const runFastScheduledChecks = async () => {
  if (!fastTasks.length) return;
  const locked = await acquireSchedulerLock("fast_5m_checks", 4 * 60 * 1000);
  if (!locked) return;
  for (const task of fastTasks) {
    try {
      await task(new Date());
    } catch (e) {
      console.error("Fast scheduled task failed:", e.message);
    }
  }
};

let hourlyTimer = null;
let fastTimer = null;
let bootTimer = null;

export const startScheduler = () => {
  if (hourlyTimer) return;

  // Non-blocking boot catch-up check after 15s
  bootTimer = setTimeout(() => {
    runScheduledChecks().catch((e) =>
      console.error("Initial scheduler check failed:", e.message),
    );
    runFastScheduledChecks().catch((e) =>
      console.error("Initial fast scheduler check failed:", e.message),
    );
  }, 15_000);
  bootTimer.unref();

  hourlyTimer = setInterval(() => {
    runScheduledChecks().catch((e) =>
      console.error("Scheduler check failed:", e.message),
    );
  }, 60 * 60 * 1000);
  hourlyTimer.unref();

  fastTimer = setInterval(() => {
    runFastScheduledChecks().catch((e) =>
      console.error("Fast scheduler check failed:", e.message),
    );
  }, 5 * 60 * 1000);
  fastTimer.unref();
};

export const stopScheduler = () => {
  if (bootTimer) {
    clearTimeout(bootTimer);
    bootTimer = null;
  }
  if (hourlyTimer) {
    clearInterval(hourlyTimer);
    hourlyTimer = null;
  }
  if (fastTimer) {
    clearInterval(fastTimer);
    fastTimer = null;
  }
};
