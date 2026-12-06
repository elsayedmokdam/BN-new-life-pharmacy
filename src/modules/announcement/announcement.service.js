import {
  ActivityActionEnum,
  AnnouncementPriorityEnum,
  AnnouncementStatusEnum,
  AnnouncementTargetScopeEnum,
} from "../../common/enum/index.js";
import { NotFoundException } from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { buildMeta, parsePagination } from "../../common/utils/index.js";
import {
  AnnouncementReceiptModel,
  PlatformAnnouncementModel,
  SubscriptionModel,
} from "../../DB/models/index.js";

/**
 * Pure matching predicate so targeting & schedule windows are unit-testable.
 */
export const announcementMatchesTenant = (
  announcement,
  { ownerId, planId, now = new Date() },
) => {
  if (!announcement) return false;
  if (announcement.status !== AnnouncementStatusEnum.PUBLISHED) return false;
  const nowMs = new Date(now).getTime();
  if (announcement.publishAt && new Date(announcement.publishAt).getTime() > nowMs) {
    return false;
  }
  if (announcement.expiresAt && new Date(announcement.expiresAt).getTime() < nowMs) {
    return false;
  }

  if (announcement.targetScope === AnnouncementTargetScopeEnum.ALL) {
    return true;
  }
  if (announcement.targetScope === AnnouncementTargetScopeEnum.OWNERS) {
    if (!ownerId) return false;
    return (announcement.targetOwnerIds || []).some(
      (id) => String(id) === String(ownerId),
    );
  }
  if (announcement.targetScope === AnnouncementTargetScopeEnum.PLANS) {
    if (!planId) return false;
    return (announcement.targetPlanIds || []).some(
      (id) => String(id) === String(planId),
    );
  }
  return false;
};

export const listActiveAnnouncementsForUser = async (
  actor,
  { includeDismissed = false } = {},
) => {
  const now = new Date();
  const latestSub = actor.ownerId
    ? await SubscriptionModel.findOne({ ownerId: actor.ownerId })
        .sort({ createdAt: -1 })
        .select("planId")
        .lean()
    : null;

  const candidates = await PlatformAnnouncementModel.find({
    status: AnnouncementStatusEnum.PUBLISHED,
    publishAt: { $lte: now },
    $or: [{ expiresAt: null }, { expiresAt: { $gte: now } }],
  })
    .sort({ priority: -1, publishAt: -1 })
    .limit(50)
    .lean();

  const matched = candidates.filter((a) =>
    announcementMatchesTenant(a, {
      ownerId: actor.ownerId,
      planId: latestSub?.planId || null,
      now,
    }),
  );

  if (!matched.length) return [];

  const receipts = await AnnouncementReceiptModel.find({
    userId: actor._id,
    announcementId: { $in: matched.map((a) => a._id) },
  }).lean();
  const receiptMap = new Map(
    receipts.map((r) => [String(r.announcementId), r]),
  );

  const enriched = matched.map((a) => {
    const r = receiptMap.get(String(a._id));
    const isCritical = a.priority === AnnouncementPriorityEnum.CRITICAL;
    return {
      _id: a._id,
      title: a.title,
      titleAr: a.titleAr,
      body: a.body,
      bodyAr: a.bodyAr,
      type: a.type,
      priority: a.priority,
      actionUrl: a.actionUrl,
      actionLabel: a.actionLabel,
      actionLabelAr: a.actionLabelAr,
      publishAt: a.publishAt,
      expiresAt: a.expiresAt,
      isRead: Boolean(r?.readAt),
      isDismissed: !isCritical && Boolean(r?.dismissedAt),
      canDismiss: !isCritical,
    };
  });

  return includeDismissed
    ? enriched
    : enriched.filter((a) => !a.isDismissed);
};

export const markAnnouncementRead = async (announcementId, actor) => {
  const exists = await PlatformAnnouncementModel.exists({ _id: announcementId });
  if (!exists) throw NotFoundException({ message: "Announcement not found" });
  const now = new Date();
  await AnnouncementReceiptModel.findOneAndUpdate(
    { announcementId, userId: actor._id },
    {
      $set: { readAt: now, ownerId: actor.ownerId || null },
    },
    { upsert: true, new: true },
  );
  return { announcementId, readAt: now };
};

export const dismissAnnouncement = async (announcementId, actor) => {
  const doc = await PlatformAnnouncementModel.findById(announcementId)
    .select("priority")
    .lean();
  if (!doc) throw NotFoundException({ message: "Announcement not found" });
  const now = new Date();
  const isCritical = doc.priority === AnnouncementPriorityEnum.CRITICAL;
  await AnnouncementReceiptModel.findOneAndUpdate(
    { announcementId, userId: actor._id },
    {
      $set: {
        readAt: now,
        ownerId: actor.ownerId || null,
        ...(isCritical ? {} : { dismissedAt: now }),
      },
    },
    { upsert: true, new: true },
  );
  return { announcementId, dismissed: !isCritical, readAt: now };
};

export const listAdminAnnouncements = async (query = {}) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "publishAt", "status"],
    defaultSort: "createdAt:desc",
  });
  const filter = {};
  if (query.status) filter.status = query.status;
  if (query.type) filter.type = query.type;
  if (query.priority) filter.priority = query.priority;

  const [data, total] = await Promise.all([
    PlatformAnnouncementModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .lean(),
    PlatformAnnouncementModel.countDocuments(filter),
  ]);
  return { count: data.length, data, meta: buildMeta({ ...p, total }) };
};

export const createAdminAnnouncement = async (input, actor, ip) => {
  const [doc] = await PlatformAnnouncementModel.create([
    {
      ...input,
      publishAt: input.publishAt ? new Date(input.publishAt) : new Date(),
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      createdBy: actor._id,
    },
  ]);

  await logActivity({
    userId: actor._id,
    action: ActivityActionEnum.ANNOUNCEMENT_CREATED,
    entityType: "platform_announcement",
    entityId: doc._id,
    newValues: {
      title: doc.title,
      type: doc.type,
      priority: doc.priority,
      targetScope: doc.targetScope,
      status: doc.status,
    },
    ip,
  });

  return doc.toObject();
};

export const updateAdminAnnouncement = async (id, patch, actor, ip) => {
  const doc = await PlatformAnnouncementModel.findById(id);
  if (!doc) throw NotFoundException({ message: "Announcement not found" });

  const oldValues = {
    title: doc.title,
    status: doc.status,
    priority: doc.priority,
    targetScope: doc.targetScope,
  };
  Object.assign(doc, {
    ...patch,
    ...(patch.publishAt ? { publishAt: new Date(patch.publishAt) } : {}),
    ...(patch.expiresAt !== undefined
      ? { expiresAt: patch.expiresAt ? new Date(patch.expiresAt) : null }
      : {}),
    updatedBy: actor._id,
  });
  await doc.save();

  await logActivity({
    userId: actor._id,
    action:
      doc.status === AnnouncementStatusEnum.ARCHIVED
        ? ActivityActionEnum.ANNOUNCEMENT_ARCHIVED
        : ActivityActionEnum.ANNOUNCEMENT_UPDATED,
    entityType: "platform_announcement",
    entityId: doc._id,
    oldValues,
    newValues: {
      title: doc.title,
      status: doc.status,
      priority: doc.priority,
    },
    ip,
  });

  return doc.toObject();
};
