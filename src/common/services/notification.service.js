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
