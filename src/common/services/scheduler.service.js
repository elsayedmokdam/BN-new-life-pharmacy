// Periodic background alerts for subscription expiration & scheduled WhatsApp dead-stock digests.
import {
  NotificationTypeEnum,
  SubscriptionStatusEnum,
  WhatsappFrequencyEnum,
} from "../enum/index.js";
import {
  NotificationSettingModel,
  SubscriptionModel,
} from "../../DB/models/index.js";
import { notifyOwner } from "./notification.service.js";
import { sendDeadStockDigest } from "../../modules/whatsapp/whatsapp.service.js";

export const runScheduledChecks = async () => {
  const now = new Date();
  const in7Days = new Date(now.getTime() + 7 * 86_400_000);

  // 1. Pre-expiration subscription reminders
  const expiring = await SubscriptionModel.find({
    status: SubscriptionStatusEnum.ACTIVE,
    expiresAt: { $gt: now, $lte: in7Days },
    $or: [
      { notifiedExpiringAt: { $exists: false } },
      { notifiedExpiringAt: { $lte: new Date(now.getTime() - 3 * 86_400_000) } },
    ],
  });

  for (const sub of expiring) {
    const daysLeft = Math.max(
      1,
      Math.ceil((new Date(sub.expiresAt).getTime() - now.getTime()) / 86_400_000),
    );
    await notifyOwner({
      ownerId: sub.ownerId,
      type: NotificationTypeEnum.SUBSCRIPTION_EXPIRING,
      title: "Subscription Expiring Soon",
      titleAr: "تنبيه قرب انتهاء الاشتراك",
      message: `Your subscription expires in ${daysLeft} day(s) on ${new Date(sub.expiresAt).toISOString().slice(0, 10)}. Please contact platform administration for cash renewal.`,
      messageAr: `ينتهي اشتراكك خلال ${daysLeft} يوم في ${new Date(sub.expiresAt).toISOString().slice(0, 10)}. يرجى التواصل مع الإدارة للتجديد النقدي.`,
      severity: "warning",
      entityType: "subscription",
      entityId: sub._id,
    });
    sub.notifiedExpiringAt = now;
    await sub.save();
  }

  // 2. Scheduled WhatsApp dead-stock digests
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
};

let timer = null;
export const startScheduler = () => {
  if (timer) return;
  // Run hourly (non-blocking)
  timer = setInterval(() => {
    runScheduledChecks().catch((e) =>
      console.error("Scheduler check failed:", e.message),
    );
  }, 60 * 60 * 1000);
  timer.unref();
};
