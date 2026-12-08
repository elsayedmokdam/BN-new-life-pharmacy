import {
  ActivityActionEnum,
  FileCategoryEnum,
  NotificationTypeEnum,
  RoleEnum,
  SupportTicketStatusEnum,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import {
  notifyOwner,
  notifySuperAdmins,
} from "../../common/services/notification.service.js";
import { buildMeta, parsePagination } from "../../common/utils/index.js";
import { savePrivateFile } from "../../middleware/uploadFiles.middleware.js";
import {
  nextSequence,
  SettingModel,
  SupportTicketModel,
  UserModel,
} from "../../DB/models/index.js";

/**
 * Strips all internal Super Admin messages (`isInternal: true`) and admin assignment
 * metadata before returning a ticket to its Pharmacy Owner.
 */
export const serializeTicketForOwner = (doc) => {
  if (!doc) return null;
  const obj = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
  delete obj.assignedAdminId;
  if (Array.isArray(obj.messages)) {
    obj.messages = obj.messages
      .filter((m) => !m.isInternal)
      .map((m) => ({
        _id: m._id,
        senderRole: m.senderRole,
        senderName:
          m.senderRole === RoleEnum.SUPER_ADMIN
            ? "Platform Support"
            : m.senderName,
        body: m.body,
        attachmentFileIds: m.attachmentFileIds || [],
        createdAt: m.createdAt,
      }));
  }
  return obj;
};

export const createSupportTicket = async (
  input,
  attachmentFile,
  actor,
  ip,
) => {
  const ownerId = actor.ownerId;
  const [owner, settings] = await Promise.all([
    UserModel.findById(ownerId).select("fullName email").lean(),
    SettingModel.findOne({ scope: "tenant", ownerId })
      .select("businessName")
      .lean(),
  ]);

  let savedFile = null;
  if (attachmentFile) {
    savedFile = await savePrivateFile({
      file: attachmentFile,
      ownerId,
      category: FileCategoryEnum.SUPPORT_ATTACHMENT,
      subDir: "support",
      uploadedBy: actor._id,
    });
  }

  const seq = await nextSequence("support_ticket");
  const ticketNumber = `TKT-${String(seq).padStart(6, "0")}`;
  const now = new Date();

  const [ticket] = await SupportTicketModel.create([
    {
      ticketNumber,
      ownerId,
      createdBy: actor._id,
      pharmacyNameSnapshot: settings?.businessName || owner?.fullName || "Pharmacy",
      ownerNameSnapshot: owner?.fullName || actor.fullName,
      ownerEmailSnapshot: owner?.email || actor.email,
      subject: input.subject,
      category: input.category,
      priority: input.priority,
      status: SupportTicketStatusEnum.OPEN,
      messages: [
        {
          senderId: actor._id,
          senderRole: RoleEnum.OWNER,
          senderName: owner?.fullName || "Owner",
          body: input.message,
          isInternal: false,
          attachmentFileIds: savedFile ? [savedFile._id] : [],
          createdAt: now,
        },
      ],
      statusHistory: [
        {
          fromStatus: null,
          toStatus: SupportTicketStatusEnum.OPEN,
          changedBy: actor._id,
          changedAt: now,
        },
      ],
      lastActivityAt: now,
    },
  ]);

  await logActivity({
    userId: actor._id,
    ownerId,
    action: ActivityActionEnum.SUPPORT_TICKET_CREATED,
    entityType: "support_ticket",
    entityId: ticket._id,
    newValues: {
      ticketNumber,
      category: ticket.category,
      priority: ticket.priority,
      subject: ticket.subject,
    },
    ip,
  });

  try {
    await notifySuperAdmins({
      type: NotificationTypeEnum.SUPPORT_TICKET_CREATED,
      alertKey: `ticket_new:${ticket._id}`,
      title: `New Support Ticket ${ticketNumber}: ${ticket.subject}`,
      titleAr: `تذكرة دعم جديدة ${ticketNumber}: ${ticket.subject}`,
      message: `${ticket.pharmacyNameSnapshot} opened a ${ticket.priority} priority ticket (${ticket.category}).`,
      messageAr: `فتحت صيدلية "${ticket.pharmacyNameSnapshot}" تذكرة دعم جديدة (${ticketNumber}).`,
      severity:
        ticket.priority === "urgent" || ticket.priority === "high"
          ? "warning"
          : "info",
      actionUrl: "/admin/support",
      entityType: "support_ticket",
      entityId: ticket._id,
    });
  } catch (err) {
    console.error("[support] Admin notification failed:", err.message);
  }

  return serializeTicketForOwner(ticket);
};

export const listOwnerTickets = async (ownerId, query = {}) => {
  const p = parsePagination(query, {
    sortable: ["lastActivityAt", "createdAt", "status"],
    defaultSort: "lastActivityAt:desc",
  });
  const filter = {
    ownerId,
    ...(query.status ? { status: query.status } : {}),
    ...(query.category ? { category: query.category } : {}),
  };
  const [rows, total] = await Promise.all([
    SupportTicketModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .lean(),
    SupportTicketModel.countDocuments(filter),
  ]);
  return {
    count: rows.length,
    data: rows.map(serializeTicketForOwner),
    meta: buildMeta({ ...p, total }),
  };
};

export const getOwnerTicketById = async (id, ownerId) => {
  const doc = await SupportTicketModel.findOne({ _id: id, ownerId }).lean();
  if (!doc) throw NotFoundException({ message: "Support ticket not found" });
  return serializeTicketForOwner(doc);
};

export const ownerReplyTicket = async (
  id,
  message,
  attachmentFile,
  actor,
  ip,
) => {
  const doc = await SupportTicketModel.findOne({
    _id: id,
    ownerId: actor.ownerId,
  });
  if (!doc) throw NotFoundException({ message: "Support ticket not found" });
  if (doc.status === SupportTicketStatusEnum.CLOSED) {
    throw BadRequestException({
      message: "Closed tickets cannot receive replies. Please open a new ticket.",
    });
  }

  let savedFile = null;
  if (attachmentFile) {
    savedFile = await savePrivateFile({
      file: attachmentFile,
      ownerId: actor.ownerId,
      category: FileCategoryEnum.SUPPORT_ATTACHMENT,
      subDir: "support",
      uploadedBy: actor._id,
    });
  }

  const now = new Date();
  doc.messages.push({
    senderId: actor._id,
    senderRole: RoleEnum.OWNER,
    senderName: doc.ownerNameSnapshot || "Owner",
    body: message,
    isInternal: false,
    attachmentFileIds: savedFile ? [savedFile._id] : [],
    createdAt: now,
  });

  if (
    doc.status === SupportTicketStatusEnum.WAITING_FOR_OWNER ||
    doc.status === SupportTicketStatusEnum.RESOLVED
  ) {
    doc.statusHistory.push({
      fromStatus: doc.status,
      toStatus: SupportTicketStatusEnum.IN_PROGRESS,
      changedBy: actor._id,
      changedAt: now,
    });
    doc.status = SupportTicketStatusEnum.IN_PROGRESS;
  }
  doc.lastActivityAt = now;
  await doc.save();

  await logActivity({
    userId: actor._id,
    ownerId: actor.ownerId,
    action: ActivityActionEnum.SUPPORT_TICKET_REPLIED,
    entityType: "support_ticket",
    entityId: doc._id,
    newValues: { ticketNumber: doc.ticketNumber, by: RoleEnum.OWNER },
    ip,
  });

  try {
    await notifySuperAdmins({
      type: NotificationTypeEnum.SUPPORT_TICKET_UPDATED,
      title: `Owner Reply on Ticket ${doc.ticketNumber}`,
      titleAr: `رد جديد من الصيدلية على التذكرة ${doc.ticketNumber}`,
      message: `${doc.pharmacyNameSnapshot} replied on "${doc.subject}".`,
      messageAr: `أضافت صيدلية "${doc.pharmacyNameSnapshot}" رداً على التذكرة "${doc.subject}".`,
      severity: "info",
      actionUrl: "/admin/support",
      entityType: "support_ticket",
      entityId: doc._id,
    });
  } catch (err) {
    console.error("[support] Admin reply notification failed:", err.message);
  }

  return serializeTicketForOwner(doc);
};

export const listAdminTickets = async (query = {}) => {
  const p = parsePagination(query, {
    sortable: ["lastActivityAt", "createdAt", "priority", "status"],
    defaultSort: "lastActivityAt:desc",
  });
  const filter = {};
  if (query.status) filter.status = query.status;
  if (query.category) filter.category = query.category;
  if (query.priority) filter.priority = query.priority;
  if (query.assignedAdminId) filter.assignedAdminId = query.assignedAdminId;
  if (query.search) {
    const rx = new RegExp(
      query.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      "i",
    );
    filter.$or = [
      { ticketNumber: rx },
      { subject: rx },
      { pharmacyNameSnapshot: rx },
      { ownerEmailSnapshot: rx },
    ];
  }

  const [data, total, summaryAgg] = await Promise.all([
    SupportTicketModel.find(filter)
      .populate("assignedAdminId", "fullName email")
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .lean(),
    SupportTicketModel.countDocuments(filter),
    SupportTicketModel.aggregate([
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
  ]);

  const summary = Object.fromEntries(
    Object.values(SupportTicketStatusEnum).map((s) => [s, 0]),
  );
  for (const row of summaryAgg) summary[row._id] = row.count;

  return {
    count: data.length,
    data,
    summary,
    meta: buildMeta({ ...p, total }),
  };
};

export const getAdminTicketById = async (id) => {
  const doc = await SupportTicketModel.findById(id)
    .populate("assignedAdminId", "fullName email")
    .lean();
  if (!doc) throw NotFoundException({ message: "Support ticket not found" });
  return doc;
};

export const adminReplyTicket = async (
  id,
  { message, isInternal = false, nextStatus },
  attachmentFile,
  actor,
  ip,
) => {
  const doc = await SupportTicketModel.findById(id);
  if (!doc) throw NotFoundException({ message: "Support ticket not found" });

  let savedFile = null;
  if (attachmentFile) {
    savedFile = await savePrivateFile({
      file: attachmentFile,
      ownerId: doc.ownerId,
      category: FileCategoryEnum.SUPPORT_ATTACHMENT,
      subDir: "support",
      uploadedBy: actor._id,
    });
  }

  const now = new Date();
  doc.messages.push({
    senderId: actor._id,
    senderRole: RoleEnum.SUPER_ADMIN,
    senderName: actor.fullName || "Platform Support",
    body: message,
    isInternal: Boolean(isInternal),
    attachmentFileIds: savedFile ? [savedFile._id] : [],
    createdAt: now,
  });

  if (!isInternal && !doc.firstRespondedAt) {
    doc.firstRespondedAt = now;
  }

  const targetStatus =
    nextStatus ||
    (!isInternal && doc.status === SupportTicketStatusEnum.OPEN
      ? SupportTicketStatusEnum.WAITING_FOR_OWNER
      : null);

  if (targetStatus && targetStatus !== doc.status) {
    doc.statusHistory.push({
      fromStatus: doc.status,
      toStatus: targetStatus,
      changedBy: actor._id,
      changedAt: now,
    });
    doc.status = targetStatus;
    if (targetStatus === SupportTicketStatusEnum.RESOLVED) doc.resolvedAt = now;
    if (targetStatus === SupportTicketStatusEnum.CLOSED) doc.closedAt = now;
  }

  doc.lastActivityAt = now;
  await doc.save();

  await logActivity({
    userId: actor._id,
    ownerId: doc.ownerId,
    action: ActivityActionEnum.SUPPORT_TICKET_REPLIED,
    entityType: "support_ticket",
    entityId: doc._id,
    newValues: {
      ticketNumber: doc.ticketNumber,
      isInternal: Boolean(isInternal),
      status: doc.status,
    },
    ip,
  });

  if (!isInternal) {
    try {
      await notifyOwner({
        ownerId: doc.ownerId,
        type: NotificationTypeEnum.SUPPORT_TICKET_UPDATED,
        title: `Support Reply on Ticket ${doc.ticketNumber}`,
        titleAr: `رد جديد من الدعم الفني على التذكرة ${doc.ticketNumber}`,
        message: `Platform Support replied to your ticket "${doc.subject}".`,
        messageAr: `قام فريق الدعم الفني بالرد على تذكرتك "${doc.subject}".`,
        severity: "info",
        actionUrl: "/owner/support",
        entityType: "support_ticket",
        entityId: doc._id,
      });
    } catch (err) {
      console.error("[support] Owner reply notification failed:", err.message);
    }
  }

  return getAdminTicketById(doc._id);
};

export const adminUpdateTicket = async (id, patch, actor, ip) => {
  const doc = await SupportTicketModel.findById(id);
  if (!doc) throw NotFoundException({ message: "Support ticket not found" });

  const oldValues = {
    status: doc.status,
    priority: doc.priority,
    assignedAdminId: doc.assignedAdminId,
  };
  const now = new Date();
  let statusChanged = false;

  if (patch.status && patch.status !== doc.status) {
    doc.statusHistory.push({
      fromStatus: doc.status,
      toStatus: patch.status,
      changedBy: actor._id,
      changedAt: now,
    });
    doc.status = patch.status;
    statusChanged = true;
    if (patch.status === SupportTicketStatusEnum.RESOLVED) doc.resolvedAt = now;
    if (patch.status === SupportTicketStatusEnum.CLOSED) doc.closedAt = now;
  }
  if (patch.priority) doc.priority = patch.priority;
  if (patch.assignedAdminId !== undefined) {
    doc.assignedAdminId = patch.assignedAdminId;
  }
  doc.lastActivityAt = now;
  await doc.save();

  await logActivity({
    userId: actor._id,
    ownerId: doc.ownerId,
    action: ActivityActionEnum.SUPPORT_TICKET_STATUS_CHANGED,
    entityType: "support_ticket",
    entityId: doc._id,
    oldValues,
    newValues: {
      status: doc.status,
      priority: doc.priority,
      assignedAdminId: doc.assignedAdminId,
    },
    ip,
  });

  if (
    statusChanged &&
    [
      SupportTicketStatusEnum.RESOLVED,
      SupportTicketStatusEnum.CLOSED,
    ].includes(doc.status)
  ) {
    try {
      await notifyOwner({
        ownerId: doc.ownerId,
        type: NotificationTypeEnum.SUPPORT_TICKET_UPDATED,
        title: `Ticket ${doc.ticketNumber} Marked as ${doc.status}`,
        titleAr: `تم تحديث حالة التذكرة ${doc.ticketNumber}`,
        message: `Your support ticket "${doc.subject}" is now "${doc.status}".`,
        messageAr: `أصبحت حالة تذكرة الدعم "${doc.subject}" هي "${doc.status}".`,
        severity: "info",
        actionUrl: "/owner/support",
        entityType: "support_ticket",
        entityId: doc._id,
      });
    } catch (err) {
      console.error("[support] Owner status notification failed:", err.message);
    }
  }

  return getAdminTicketById(doc._id);
};
