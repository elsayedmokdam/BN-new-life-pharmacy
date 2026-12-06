import {
  NotificationTypeEnum,
  RoleEnum,
  UserStatusEnum,
} from "../enum/index.js";
import {
  NotificationModel,
  NotificationSettingModel,
  UserModel,
} from "../../DB/models/index.js";

export const buildLowStockAlertKey = (branchId, medicineId) =>
  `low_stock:${String(branchId)}:${String(medicineId)}`;

export const buildPredictiveStockAlertKey = (branchId, medicineId, userId) =>
  `predictive_stock:${String(branchId)}:${String(medicineId)}:${String(userId)}`;

const ALERT_LEVEL_LABELS = {
  out_of_stock: { en: "Out of Stock", ar: "نفد المخزون" },
  critical: { en: "Critical Stock Alert", ar: "تنبيه مخزون حرج" },
  warning: { en: "Stock Warning", ar: "تحذير انخفاض مخزون" },
  approaching_low: { en: "Approaching Low Stock", ar: "اقتراب انخفاض المخزون" },
};

/**
 * Dispatches independent per-recipient predictive stock transition alerts to
 * the Pharmacy Owner + any explicitly authorized branch employees
 * (`permissions.canViewStockAlerts: true`).
 *
 * Each recipient gets an independent `alertKey` (`predictive_stock:branch:med:user`)
 * so deduplication works per recipient without index collisions, while resolving
 * any prior alert-level notification for that recipient to preserve full history.
 * Never throws so core transactions remain unaffected.
 */
export const dispatchPredictiveStockAlerts = async ({
  ownerId,
  recipientUserIds = [],
  branchId,
  branchName = "",
  medicineId,
  brandName,
  brandNameAr,
  alertLevel,
  severity = "warning",
  availableSellableStock = 0,
  avgDailySales = 0,
  avgMonthlySales = 0,
  forecastedDailyDemand = 0,
  predictedDaysRemaining = null,
  predictedStockoutDate = null,
  suggestedReorderUnits = 0,
  isStripBased = false,
  stripsPerPack = 1,
}) => {
  try {
    if (!ownerId || !branchId || !medicineId || !recipientUserIds.length) return;

    // Respect tenant-level lowStockAlerts preference
    const ns = await NotificationSettingModel.findOne({ ownerId }).lean();
    if (ns && ns.lowStockAlerts === false) return;

    const labels = ALERT_LEVEL_LABELS[alertLevel] || ALERT_LEVEL_LABELS.warning;
    const stockoutStr = predictedStockoutDate
      ? new Date(predictedStockoutDate).toISOString().slice(0, 10)
      : null;
    const daysTextEn =
      predictedDaysRemaining !== null
        ? `~${predictedDaysRemaining} day(s) remaining${stockoutStr ? ` (est. stockout ${stockoutStr})` : ""}`
        : "no remaining sellable stock";
    const daysTextAr =
      predictedDaysRemaining !== null
        ? `المتبقي ~${predictedDaysRemaining} يوم${stockoutStr ? ` (نفاد متوقع ${stockoutStr})` : ""}`
        : "لا يوجد رصيد متاح للبيع";

    const branchPrefixEn = branchName ? `[${branchName}] ` : "";
    const branchPrefixAr = branchName ? `[${branchName}] ` : "";
    const medEn = brandName || "Medicine";
    const medAr = brandNameAr || medEn;
    const unitEn = isStripBased ? "strip(s)" : "unit(s)";
    const unitAr = isStripBased ? "شريط" : "وحدة";

    const title = `${branchPrefixEn}${labels.en}: ${medEn}`;
    const titleAr = `${branchPrefixAr}${labels.ar}: ${medAr}`;
    const message = `${medEn} (${branchName || "Branch"}): ${availableSellableStock} ${unitEn} sellable, avg ${avgDailySales}/day, ${daysTextEn}.${suggestedReorderUnits > 0 ? ` Suggested reorder: ${suggestedReorderUnits} ${unitEn}.` : ""}`;
    const messageAr = `${medAr} (${branchName || "الفرع"}): المتاح ${availableSellableStock} ${unitAr}، متوسط البيع ${avgDailySales}/يوم، ${daysTextAr}.${suggestedReorderUnits > 0 ? ` مقترح إعادة الطلب: ${suggestedReorderUnits} ${unitAr}.` : ""}`;

    const metadata = {
      alertLevel,
      branchId: String(branchId),
      branchName,
      medicineId: String(medicineId),
      medicineName: medEn,
      availableSellableStock,
      avgDailySales,
      avgMonthlySales,
      forecastedDailyDemand,
      predictedDaysRemaining,
      predictedStockoutDate: stockoutStr,
      suggestedReorderUnits,
      isStripBased,
      stripsPerPack,
    };

    const now = new Date();
    const uniqueRecipients = [...new Set(recipientUserIds.map(String))];

    for (const recipientId of uniqueRecipients) {
      const alertKey = buildPredictiveStockAlertKey(
        branchId,
        medicineId,
        recipientId,
      );
      try {
        // Resolve previous active alert for this recipient to preserve state-transition history
        await NotificationModel.updateMany(
          { ownerId, alertKey, status: "active" },
          { $set: { status: "resolved", resolvedAt: now } },
        );

        await NotificationModel.create({
          userId: recipientId,
          ownerId,
          branchId,
          type: NotificationTypeEnum.LOW_STOCK,
          title,
          titleAr,
          message,
          messageAr,
          severity,
          alertKey,
          status: "active",
          actionUrl:
            recipientId === String(ownerId)
              ? "/owner/inventory"
              : "/staff/inventory",
          metadata,
          entityType: "medicine",
          entityId: medicineId,
        });
      } catch (e) {
        if (e.code !== 11000) {
          console.error(
            `dispatchPredictiveStockAlerts failed for user ${recipientId}:`,
            e.message,
          );
        }
      }
    }
  } catch (e) {
    console.error("dispatchPredictiveStockAlerts error:", e.message);
  }
};

/**
 * Resolves all active predictive (and legacy) low-stock notifications for a
 * (ownerId, branchId, medicineId) once stock returns to a healthy state.
 */
export const resolvePredictiveStockAlerts = async ({
  ownerId,
  branchId,
  medicineId,
}) => {
  try {
    if (!ownerId || !branchId || !medicineId) return;
    const prefix = `predictive_stock:${String(branchId)}:${String(medicineId)}:`;
    const legacyKey = buildLowStockAlertKey(branchId, medicineId);
    const now = new Date();

    await NotificationModel.updateMany(
      {
        ownerId,
        status: "active",
        $or: [
          { alertKey: { $regex: `^${prefix}` } },
          { alertKey: legacyKey },
        ],
      },
      { $set: { status: "resolved", resolvedAt: now } },
    );
  } catch (e) {
    console.error("resolvePredictiveStockAlerts failed:", e.message);
  }
};

/**
 * Deduplicated smart low-stock alert:
 * Maintains at most ONE active alert per (ownerId, branchId, medicineId).
 * Never throws so core transactions remain unaffected.
 */
export const upsertLowStockAlert = async ({
  ownerId,
  branchId,
  medicineId,
  brandName,
  availableQuantity,
  threshold,
  suggestedReorderQty = 0,
}) => {
  try {
    if (!ownerId || !branchId || !medicineId) return;
    const alertKey = buildLowStockAlertKey(branchId, medicineId);
    const isOut = availableQuantity <= 0;
    const severity = isOut ? "critical" : "warning";
    const computedReorder =
      suggestedReorderQty > 0
        ? suggestedReorderQty
        : Math.max(1, threshold * 2 - availableQuantity);

    const title = isOut
      ? `Out of Stock: ${brandName}`
      : `Low Stock Alert: ${brandName}`;
    const titleAr = isOut
      ? `نفد المخزون: ${brandName}`
      : `تنبيه انخفاض مخزون: ${brandName}`;
    const message = `${brandName} has ${availableQuantity} units remaining (threshold: ${threshold}). Suggested reorder: ${computedReorder}.`;
    const messageAr = `${brandName}: المتبقي ${availableQuantity} وحدة (الحد الأدنى: ${threshold}). مقترح إعادة الطلب: ${computedReorder}.`;

    await NotificationModel.findOneAndUpdate(
      { ownerId, alertKey, status: "active" },
      {
        $set: {
          title,
          titleAr,
          message,
          messageAr,
          severity,
          metadata: {
            currentStock: availableQuantity,
            threshold,
            suggestedReorderQty: computedReorder,
          },
          ...(isOut ? { isRead: false } : {}),
        },
        $setOnInsert: {
          userId: ownerId,
          ownerId,
          branchId,
          type: NotificationTypeEnum.LOW_STOCK,
          alertKey,
          status: "active",
          entityType: "medicine",
          entityId: medicineId,
        },
      },
      { upsert: true, new: true },
    );
  } catch (e) {
    if (e.code !== 11000) {
      console.error("upsertLowStockAlert failed:", e.message);
    }
  }
};

/** Auto-resolves an active low-stock alert when stock rises above threshold. */
export const resolveLowStockAlert = async ({ ownerId, branchId, medicineId }) => {
  try {
    if (!ownerId || !branchId || !medicineId) return;
    const alertKey = buildLowStockAlertKey(branchId, medicineId);
    await NotificationModel.updateMany(
      { ownerId, alertKey, status: "active" },
      { $set: { status: "resolved", resolvedAt: new Date() } },
    );
  } catch (e) {
    console.error("resolveLowStockAlert failed:", e.message);
  }
};

/** Never throws: notifications must never break core business transactions. */
export const notifyUser = async ({
  userId,
  ownerId = null,
  branchId = null,
  type,
  title,
  titleAr,
  message,
  messageAr,
  severity = "info",
  alertKey = null,
  actionUrl = null,
  metadata = null,
  preferenceKey = null,
  entityType,
  entityId,
}) => {
  try {
    if (!userId) return null;

    if (ownerId && preferenceKey) {
      const ns = await NotificationSettingModel.findOne({ ownerId })
        .select(`inAppEnabled ${preferenceKey}`)
        .lean();
      if (ns && (ns.inAppEnabled === false || ns[preferenceKey] === false)) {
        return null;
      }
    }

    if (alertKey && ownerId) {
      return await NotificationModel.findOneAndUpdate(
        { ownerId, alertKey, status: "active" },
        {
          $setOnInsert: {
            userId,
            ownerId,
            branchId,
            type,
            title,
            titleAr: titleAr ?? title,
            message,
            messageAr: messageAr ?? message,
            severity,
            alertKey,
            actionUrl,
            metadata,
            status: "active",
            entityType,
            entityId,
          },
        },
        { upsert: true, new: true },
      );
    }

    return await NotificationModel.create({
      userId,
      ownerId,
      branchId,
      type,
      title,
      titleAr: titleAr ?? title,
      message,
      messageAr: messageAr ?? message,
      severity,
      alertKey,
      actionUrl,
      metadata,
      entityType,
      entityId,
    });
  } catch (e) {
    if (e.code !== 11000) {
      console.error("notifyUser failed:", e.message);
    }
    return null;
  }
};

export const notifyOwner = async ({
  ownerId,
  branchId = null,
  type,
  title,
  titleAr,
  message,
  messageAr,
  severity = "info",
  alertKey = null,
  actionUrl = null,
  metadata = null,
  preferenceKey = null,
  entityType,
  entityId,
}) => {
  if (!ownerId) return null;
  return notifyUser({
    userId: ownerId,
    ownerId,
    branchId,
    type,
    title,
    titleAr,
    message,
    messageAr,
    severity,
    alertKey,
    actionUrl,
    metadata,
    preferenceKey,
    entityType,
    entityId,
  });
};

export const notifySuperAdmins = async ({
  exceptUserId,
  type,
  title,
  titleAr,
  message,
  messageAr,
  severity = "info",
  entityType,
  entityId,
}) => {
  try {
    const admins = await UserModel.find({
      role: RoleEnum.SUPER_ADMIN,
      status: UserStatusEnum.ACTIVE,
      ...(exceptUserId ? { _id: { $ne: exceptUserId } } : {}),
    })
      .select("_id")
      .lean();
    if (!admins.length) return;
    await NotificationModel.insertMany(
      admins.map((a) => ({
        userId: a._id,
        ownerId: null,
        type,
        title,
        titleAr: titleAr ?? title,
        message,
        messageAr: messageAr ?? message,
        severity,
        entityType,
        entityId,
      })),
    );
  } catch (e) {
    console.error("notifySuperAdmins failed:", e.message);
  }
};
