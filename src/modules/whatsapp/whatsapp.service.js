import {
  ActivityActionEnum,
  NotificationTypeEnum,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ForbiddenException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { notifyOwner } from "../../common/services/notification.service.js";
import {
  NotificationSettingModel,
  SubscriptionModel,
} from "../../DB/models/index.js";
import { formatMoneyComma } from "../accounting/money.js";
import { getDeadStockReport } from "../inventory/inventory.service.js";
import {
  getPlatformSettings,
  getTenantSettings,
} from "../settings/settings.service.js";
import { sendWhatsAppMessage } from "./whatsapp.provider.js";

export const getNotificationSettings = async (ownerId) => {
  let doc = await NotificationSettingModel.findOne({ ownerId }).lean();
  if (!doc) {
    [doc] = await NotificationSettingModel.create([{ ownerId }]);
    doc = doc.toObject();
  }
  return doc;
};

export const updateNotificationSettings = async (patch, user, ip) => {
  const before = await getNotificationSettings(user.ownerId);
  const updated = await NotificationSettingModel.findOneAndUpdate(
    { ownerId: user.ownerId },
    { $set: patch },
    { new: true, upsert: true },
  ).lean();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    action: ActivityActionEnum.SETTINGS_UPDATED,
    entityType: "notification_settings",
    oldValues: {
      whatsappEnabled: before.whatsappEnabled,
      whatsappFrequency: before.whatsappFrequency,
    },
    newValues: patch,
    ip,
  });
  return updated;
};

const consumeWhatsappQuota = async (ownerId) => {
  const periodKey = new Date().toISOString().slice(0, 7);
  const sub = await SubscriptionModel.findOne({ ownerId }).sort({
    createdAt: -1,
  });
  if (!sub) return;
  if (sub.quotaPeriodKey !== periodKey) {
    sub.quotaPeriodKey = periodKey;
    sub.ocrUsedThisMonth = 0;
    sub.whatsappUsedThisMonth = 0;
  }
  const quota = sub.planSnapshot?.monthlyWhatsappQuota ?? 200;
  if (quota > 0 && sub.whatsappUsedThisMonth >= quota) {
    throw ForbiddenException({
      message: `Monthly WhatsApp quota (${quota}) reached for your subscription plan`,
    });
  }
  sub.whatsappUsedThisMonth += 1;
  await sub.save();
};

export const sendDeadStockDigest = async (user) => {
  const platform = await getPlatformSettings();
  if (!platform.whatsappGloballyEnabled) {
    throw ForbiddenException({ message: "WhatsApp integration is disabled globally" });
  }

  const ns = await getNotificationSettings(user.ownerId);
  if (!ns.whatsappEnabled || !ns.whatsappPhone) {
    throw BadRequestException({
      message: "Enable WhatsApp notifications and set an owner phone number first",
    });
  }

  await consumeWhatsappQuota(user.ownerId);
  const tenant = await getTenantSettings(user.ownerId);
  const report = await getDeadStockReport(
    { days: tenant.slowStockDays, limit: "15" },
    user,
  );

  const lines = report.data.slice(0, 10).map(
    (item, idx) =>
      `${idx + 1}. ${item.medicine?.brandName ?? "-"} (${item.branch?.name ?? "-"}) — Qty: ${item.availableQuantity}, Days idle: ${item.daysWithoutSales}, Frozen: ${formatMoneyComma(item.frozenCapitalMinor)} ${tenant.currency}`,
  );

  const bodyText =
    lines.length > 0
      ? `[${tenant.businessName}] Slow/Dead Stock Report (${report.thresholdDays}d)\nTotal Frozen Capital: ${formatMoneyComma(report.totalFrozenCapitalMinor)} ${tenant.currency}\n\n${lines.join("\n")}`
      : `[${tenant.businessName}] Slow/Dead Stock Report (${report.thresholdDays}d): No dead stock found.`;

  const delivery = await sendWhatsAppMessage({
    toPhone: ns.whatsappPhone,
    templateName: "dead_stock_report",
    bodyText,
    languageCode: tenant.defaultLanguage ?? "ar",
  });

  await NotificationSettingModel.updateOne(
    { ownerId: user.ownerId },
    { $set: { lastWhatsappDeadStockSentAt: new Date() } },
  );

  await notifyOwner({
    ownerId: user.ownerId,
    type: NotificationTypeEnum.DEAD_STOCK,
    title: "WhatsApp Dead Stock Report Sent",
    titleAr: "تم إرسال تقرير المخزون الراكد عبر واتساب",
    message: `Dead stock digest (${report.count} items) sent to ${ns.whatsappPhone}.`,
    messageAr: `تم إرسال تقرير المخزون الراكد (${report.count} صنف) إلى ${ns.whatsappPhone}.`,
  });

  return { delivery, itemsIncluded: lines.length, totalFrozenCapitalMinor: report.totalFrozenCapitalMinor };
};

export const sendTestWhatsApp = async (user) => {
  const ns = await getNotificationSettings(user.ownerId);
  if (!ns.whatsappPhone) {
    throw BadRequestException({ message: "Configure a WhatsApp phone number first" });
  }
  const tenant = await getTenantSettings(user.ownerId);
  return sendWhatsAppMessage({
    toPhone: ns.whatsappPhone,
    templateName: "test_connection",
    bodyText: `[${tenant.businessName}] WhatsApp Business API connection test successful.`,
    languageCode: tenant.defaultLanguage ?? "ar",
  });
};
