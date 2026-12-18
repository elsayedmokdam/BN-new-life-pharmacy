import { isWhatsappEnabled } from "../../config.js";
import {
  ActivityActionEnum,
  NotificationTypeEnum,
  WhatsappEventTypeEnum,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ForbiddenException,
} from "../../common/exceptions/index.js";

const WHATSAPP_DISABLED_MSG =
  "WhatsApp integration is temporarily disabled pending Meta Business Verification.";

const throwWhatsappTemporarilyDisabled = () => {
  const err = new Error(WHATSAPP_DISABLED_MSG, {
    cause: { status: 503, code: "WHATSAPP_TEMPORARILY_DISABLED" },
  });
  err.code = "WHATSAPP_TEMPORARILY_DISABLED";
  throw err;
};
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
  // TEMPORARILY DISABLED pending Meta Business Verification.
  if (!isWhatsappEnabled()) {
    throwWhatsappTemporarilyDisabled();
  }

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

  // Strictly sends via THIS tenant's own connected WhatsApp Business account (never central fallback)
  const delivery = await sendWhatsAppMessage({
    tenantId: user.ownerId,
    recipientPhone: ns.whatsappPhone,
    message: bodyText,
    eventType: WhatsappEventTypeEnum.DEAD_STOCK_DIGEST,
    languageCode: tenant.defaultLanguage ?? "ar",
    mode: "tenant",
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

  return {
    delivery,
    itemsIncluded: lines.length,
    totalFrozenCapitalMinor: report.totalFrozenCapitalMinor,
  };
};

export const sendTestWhatsApp = async (user, options = {}) => {
  // TEMPORARILY DISABLED pending Meta Business Verification.
  if (!isWhatsappEnabled()) {
    throwWhatsappTemporarilyDisabled();
  }

  const ns = await getNotificationSettings(user.ownerId);
  const targetPhone = options.recipientPhone || ns.whatsappPhone;
  if (!targetPhone) {
    throw BadRequestException({
      message: "Configure a recipient WhatsApp phone number first",
    });
  }
  const tenant = await getTenantSettings(user.ownerId);
  return sendWhatsAppMessage({
    tenantId: user.ownerId,
    recipientPhone: targetPhone,
    message: `[${tenant.businessName}] WhatsApp Business API connection test successful.`,
    templateName: options.templateName || "",
    languageCode: options.languageCode || tenant.defaultLanguage || "ar",
    eventType: WhatsappEventTypeEnum.TEST_MESSAGE,
    mode: "tenant",
  });
};

/**
 * Non-blocking, tenant-isolated Sales Invoice WhatsApp confirmation.
 * Uses strictly the owning pharmacy's connected WhatsApp account.
 * NEVER throws or rolls back a completed sales transaction.
 */
export const dispatchSalesInvoiceWhatsappNotification = async ({
  ownerId,
  sale,
  customer,
}) => {
  try {
    // TEMPORARILY DISABLED pending Meta Business Verification.
    if (!isWhatsappEnabled()) return null;
    if (!ownerId || !sale || !customer?.phone) return null;
    if (customer.whatsappOptOut) return null;

    const [platform, ns] = await Promise.all([
      getPlatformSettings(),
      getNotificationSettings(ownerId),
    ]);
    if (
      !platform.whatsappGloballyEnabled ||
      !ns.whatsappEnabled ||
      !ns.whatsappSalesConfirmationsEnabled
    ) {
      return null;
    }

    const tenant = await getTenantSettings(ownerId);
    const totalFormatted = `${formatMoneyComma(sale.totalMinor ?? 0)} ${tenant.currency || "EGP"}`;
    const isAr = (tenant.defaultLanguage || "ar") === "ar";
    const bodyText = isAr
      ? `مرحباً ${customer.name || ""}، تم تأكيد فاتورتك رقم ${sale.invoiceNumber} من ${tenant.businessName} بإجمالي ${totalFormatted}. شكراً لتعاملك معنا.`
      : `Hello ${customer.name || ""}, your invoice #${sale.invoiceNumber} from ${tenant.businessName} (Total: ${totalFormatted}) is confirmed. Thank you!`;

    return await sendWhatsAppMessage({
      tenantId: ownerId,
      recipientPhone: customer.phone,
      customerId: customer._id,
      message: bodyText,
      templateComponents: [
        {
          type: "body",
          parameters: [
            { type: "text", text: String(customer.name || "Customer") },
            { type: "text", text: String(sale.invoiceNumber || "") },
            { type: "text", text: totalFormatted },
          ],
        },
      ],
      languageCode: tenant.defaultLanguage || "ar",
      eventType: WhatsappEventTypeEnum.SALES_INVOICE_CONFIRMATION,
      entityType: "sales_invoice",
      entityId: sale._id,
      idempotencyKey: `sale_confirm:${String(sale._id)}`,
      mode: "tenant",
    });
  } catch (err) {
    // Non-blocking: WhatsApp failures must never roll back a sale
    if (err?.code !== "WHATSAPP_NOT_CONNECTED" && err?.code !== "WHATSAPP_TEMPLATE_REQUIRED_OUTSIDE_WINDOW") {
      console.error("[WhatsApp Sale Notification] failed:", err?.message);
    }
    return null;
  }
};

/**
 * Non-blocking, tenant-isolated Delivery Order / Status Update WhatsApp notification.
 * Uses strictly the owning pharmacy's connected WhatsApp account.
 * NEVER throws or rolls back a delivery status change.
 */
export const dispatchDeliveryWhatsappNotification = async ({
  ownerId,
  sale,
  customer,
  deliveryStatus,
  eventType = WhatsappEventTypeEnum.DELIVERY_STATUS_UPDATE,
}) => {
  try {
    // TEMPORARILY DISABLED pending Meta Business Verification.
    if (!isWhatsappEnabled()) return null;
    if (!ownerId || !sale) return null;
    const recipientPhone = customer?.phone || sale.deliveryPhone || "";
    if (!recipientPhone) return null;
    if (customer?.whatsappOptOut) return null;

    const [platform, ns] = await Promise.all([
      getPlatformSettings(),
      getNotificationSettings(ownerId),
    ]);
    if (
      !platform.whatsappGloballyEnabled ||
      !ns.whatsappEnabled ||
      !ns.whatsappDeliveryUpdatesEnabled
    ) {
      return null;
    }

    const tenant = await getTenantSettings(ownerId);
    const isAr = (tenant.defaultLanguage || "ar") === "ar";
    const statusLabelAr = {
      preparing: "جاري تجهيز طلبك",
      out_for_delivery: "طلبك في الطريق مع المندوب",
      delivered: "تم تسليم طلبك بنجاح",
      failed: "تعذر تسليم طلبك، سنتواصل معك",
      returned: "تم إرجاع طلب التوصيل للصيدلية",
    };
    const statusLabelEn = {
      preparing: "Your order is being prepared",
      out_for_delivery: "Your order is out for delivery",
      delivered: "Your order has been delivered",
      failed: "We could not complete delivery and will contact you",
      returned: "Your delivery order was returned to the pharmacy",
    };

    const statusText = isAr
      ? statusLabelAr[deliveryStatus] || `تحديث حالة الطلب: ${deliveryStatus}`
      : statusLabelEn[deliveryStatus] || `Order status update: ${deliveryStatus}`;

    const bodyText = isAr
      ? `[${tenant.businessName}] طلب رقم ${sale.invoiceNumber}: ${statusText}.`
      : `[${tenant.businessName}] Order #${sale.invoiceNumber}: ${statusText}.`;

    return await sendWhatsAppMessage({
      tenantId: ownerId,
      recipientPhone,
      customerId: customer?._id ?? null,
      message: bodyText,
      templateComponents: [
        {
          type: "body",
          parameters: [
            { type: "text", text: String(sale.invoiceNumber || "") },
            { type: "text", text: statusText },
          ],
        },
      ],
      languageCode: tenant.defaultLanguage || "ar",
      eventType,
      entityType: "sales_invoice",
      entityId: sale._id,
      idempotencyKey: `delivery_status:${String(sale._id)}:${String(deliveryStatus)}`,
      mode: "tenant",
    });
  } catch (err) {
    if (err?.code !== "WHATSAPP_NOT_CONNECTED" && err?.code !== "WHATSAPP_TEMPLATE_REQUIRED_OUTSIDE_WINDOW") {
      console.error("[WhatsApp Delivery Notification] failed:", err?.message);
    }
    return null;
  }
};

/**
 * Platform-level subscription expiration WhatsApp alert to Pharmacy Owner.
 * Explicitly uses `mode: "platform"` (the central platform WhatsApp number) — NEVER another tenant's credentials.
 */
export const dispatchPlatformSubscriptionWhatsappAlert = async ({
  ownerId,
  pharmacyName,
  planName,
  expirationDate,
  remainingDays,
  isExpired,
  alertKey,
}) => {
  try {
    // TEMPORARILY DISABLED pending Meta Business Verification.
    if (!isWhatsappEnabled()) return null;
    if (!ownerId) return null;
    const [platform, ns] = await Promise.all([
      getPlatformSettings(),
      getNotificationSettings(ownerId),
    ]);
    if (
      !platform.whatsappGloballyEnabled ||
      !ns.whatsappEnabled ||
      !ns.whatsappSubscriptionAlertsEnabled ||
      !ns.whatsappPhone
    ) {
      return null;
    }

    const bodyText = isExpired
      ? `[Newlife Pharmacy] ${pharmacyName || "Your pharmacy"}: Your "${planName}" subscription expired on ${expirationDate}. Please contact Platform Administration to renew.`
      : `[Newlife Pharmacy] ${pharmacyName || "Your pharmacy"}: Your "${planName}" subscription expires on ${expirationDate} (${remainingDays} day(s) remaining).`;

    return await sendWhatsAppMessage({
      tenantId: ownerId,
      recipientPhone: ns.whatsappPhone,
      message: bodyText,
      eventType: WhatsappEventTypeEnum.SUBSCRIPTION_ALERT,
      idempotencyKey: alertKey ? `wa_sub:${alertKey}` : null,
      mode: "platform",
    });
  } catch (err) {
    console.error("[Platform WhatsApp Subscription Alert] failed:", err?.message);
    return null;
  }
};
