import {
  ActivityActionEnum,
  FeedbackStatusEnum,
  NotificationTypeEnum,
} from "../../common/enum/index.js";
import { NotFoundException } from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import {
  notifyOwner,
  notifySuperAdmins,
} from "../../common/services/notification.service.js";
import { buildMeta, parsePagination } from "../../common/utils/index.js";
import {
  nextSequence,
  PlatformFeedbackModel,
  SettingModel,
  UserModel,
} from "../../DB/models/index.js";

/**
 * Strips Super Admin private internal notes before sending feedback to its Owner.
 */
export const serializeFeedbackForOwner = (doc) => {
  if (!doc) return null;
  const obj = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
  delete obj.internalNotes;
  delete obj.reviewedBy;
  return obj;
};

export const submitFeedback = async (input, actor, ip) => {
  const ownerId = actor.ownerId;
  const [owner, settings] = await Promise.all([
    UserModel.findById(ownerId).select("fullName").lean(),
    SettingModel.findOne({ scope: "tenant", ownerId })
      .select("businessName")
      .lean(),
  ]);

  const seq = await nextSequence("platform_feedback");
  const referenceNumber = `FDB-${String(seq).padStart(6, "0")}`;

  const [doc] = await PlatformFeedbackModel.create([
    {
      referenceNumber,
      ownerId,
      submittedBy: actor._id,
      pharmacyNameSnapshot: settings?.businessName || owner?.fullName || "Pharmacy",
      ownerNameSnapshot: owner?.fullName || actor.fullName,
      category: input.category,
      title: input.title,
      description: input.description,
      moduleArea: input.moduleArea || null,
      status: FeedbackStatusEnum.UNDER_REVIEW,
    },
  ]);

  await logActivity({
    userId: actor._id,
    ownerId,
    action: ActivityActionEnum.FEEDBACK_SUBMITTED,
    entityType: "platform_feedback",
    entityId: doc._id,
    newValues: { referenceNumber, category: doc.category, title: doc.title },
    ip,
  });

  try {
    await notifySuperAdmins({
      type: NotificationTypeEnum.SYSTEM,
      alertKey: `feedback_new:${doc._id}`,
      title: `New Feedback (${referenceNumber}): ${doc.title}`,
      titleAr: `مقترح / ملاحظة جديدة (${referenceNumber}): ${doc.title}`,
      message: `${doc.pharmacyNameSnapshot} submitted a ${doc.category.replace(/_/g, " ")}.`,
      messageAr: `أرسلت صيدلية "${doc.pharmacyNameSnapshot}" مقترحاً جديداً بعنوان "${doc.title}".`,
      severity: "info",
      actionUrl: "/admin/feedback",
      entityType: "platform_feedback",
      entityId: doc._id,
    });
  } catch (err) {
    console.error("[feedback] Admin notification failed:", err.message);
  }

  return serializeFeedbackForOwner(doc);
};

export const listMyFeedback = async (ownerId, query = {}) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "status"],
    defaultSort: "createdAt:desc",
  });
  const filter = {
    ownerId,
    ...(query.category ? { category: query.category } : {}),
    ...(query.status ? { status: query.status } : {}),
  };
  const [rows, total] = await Promise.all([
    PlatformFeedbackModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .lean(),
    PlatformFeedbackModel.countDocuments(filter),
  ]);
  return {
    count: rows.length,
    data: rows.map(serializeFeedbackForOwner),
    meta: buildMeta({ ...p, total }),
  };
};

export const listAdminFeedback = async (query = {}) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "status", "category"],
    defaultSort: "createdAt:desc",
  });
  const filter = {};
  if (query.category) filter.category = query.category;
  if (query.status) filter.status = query.status;
  if (query.search) {
    const rx = new RegExp(
      query.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      "i",
    );
    filter.$or = [
      { referenceNumber: rx },
      { title: rx },
      { description: rx },
      { pharmacyNameSnapshot: rx },
    ];
  }

  const [data, total, summaryAgg] = await Promise.all([
    PlatformFeedbackModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .lean(),
    PlatformFeedbackModel.countDocuments(filter),
    PlatformFeedbackModel.aggregate([
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
  ]);

  const summary = Object.fromEntries(
    Object.values(FeedbackStatusEnum).map((s) => [s, 0]),
  );
  for (const row of summaryAgg) summary[row._id] = row.count;

  return { count: data.length, data, summary, meta: buildMeta({ ...p, total }) };
};

export const updateAdminFeedback = async (id, patch, actor, ip) => {
  const doc = await PlatformFeedbackModel.findById(id);
  if (!doc) throw NotFoundException({ message: "Feedback item not found" });

  const oldStatus = doc.status;
  if (patch.status) doc.status = patch.status;
  if (patch.category) doc.category = patch.category;
  if (patch.internalNote) {
    doc.internalNotes.push({
      note: patch.internalNote,
      authorId: actor._id,
      createdAt: new Date(),
    });
  }
  if (patch.adminResponse !== undefined) {
    doc.adminResponse = patch.adminResponse;
    if (patch.adminResponse) doc.respondedAt = new Date();
  }
  doc.reviewedBy = actor._id;
  await doc.save();

  await logActivity({
    userId: actor._id,
    ownerId: doc.ownerId,
    action: ActivityActionEnum.FEEDBACK_UPDATED,
    entityType: "platform_feedback",
    entityId: doc._id,
    oldValues: { status: oldStatus },
    newValues: {
      status: doc.status,
      hasAdminResponse: Boolean(doc.adminResponse),
    },
    ip,
  });

  if (doc.status !== oldStatus || patch.adminResponse) {
    try {
      await notifyOwner({
        ownerId: doc.ownerId,
        type: NotificationTypeEnum.FEEDBACK_UPDATED,
        title: `Feedback ${doc.referenceNumber} Updated`,
        titleAr: `تحديث حالة مقترحك ${doc.referenceNumber}`,
        message: `Your submission "${doc.title}" is now marked "${doc.status}".`,
        messageAr: `تم تحديث حالة مقترحك "${doc.title}" إلى "${doc.status}".`,
        severity: "info",
        actionUrl: "/owner/support",
        entityType: "platform_feedback",
        entityId: doc._id,
      });
    } catch (err) {
      console.error("[feedback] Owner notification failed:", err.message);
    }
  }

  return doc.toObject();
};
