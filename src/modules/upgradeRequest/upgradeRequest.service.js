import {
  ACTIVE_UPGRADE_REQUEST_STATUSES,
  ActivityActionEnum,
  NotificationTypeEnum,
  RoleEnum,
  SubscriptionPlanStatusEnum,
  UpgradeRequestStatusEnum,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { runInTransaction } from "../../common/services/db.transaction.js";
import { sendEmail } from "../../common/services/mail.service.js";
import {
  notifyOwner,
  notifySuperAdmins,
} from "../../common/services/notification.service.js";
import { buildMeta, parsePagination } from "../../common/utils/index.js";
import { SMTP_HOST } from "../../config.js";
import {
  nextSequence,
  PharmacyModel,
  SettingModel,
  SubscriptionModel,
  SubscriptionPlanModel,
  SubscriptionUpgradeRequestModel,
  UserModel,
} from "../../DB/models/index.js";
import { buildAdminPlatformContactDto } from "../settings/platformContact.service.js";
import { getPlatformSettings } from "../settings/settings.service.js";
import { assignSubscriptionWithCash } from "../subscription/subscription.service.js";

export const ALLOWED_UPGRADE_STATUS_TRANSITIONS = {
  [UpgradeRequestStatusEnum.PENDING]: [
    UpgradeRequestStatusEnum.CONTACTED,
    UpgradeRequestStatusEnum.NEGOTIATING,
    UpgradeRequestStatusEnum.APPROVED,
    UpgradeRequestStatusEnum.REJECTED,
    UpgradeRequestStatusEnum.COMPLETED,
    UpgradeRequestStatusEnum.CANCELLED,
  ],
  [UpgradeRequestStatusEnum.CONTACTED]: [
    UpgradeRequestStatusEnum.NEGOTIATING,
    UpgradeRequestStatusEnum.APPROVED,
    UpgradeRequestStatusEnum.REJECTED,
    UpgradeRequestStatusEnum.COMPLETED,
    UpgradeRequestStatusEnum.CANCELLED,
  ],
  [UpgradeRequestStatusEnum.NEGOTIATING]: [
    UpgradeRequestStatusEnum.CONTACTED,
    UpgradeRequestStatusEnum.APPROVED,
    UpgradeRequestStatusEnum.REJECTED,
    UpgradeRequestStatusEnum.COMPLETED,
    UpgradeRequestStatusEnum.CANCELLED,
  ],
  [UpgradeRequestStatusEnum.APPROVED]: [
    UpgradeRequestStatusEnum.COMPLETED,
    UpgradeRequestStatusEnum.REJECTED,
    UpgradeRequestStatusEnum.CANCELLED,
  ],
  [UpgradeRequestStatusEnum.REJECTED]: [],
  [UpgradeRequestStatusEnum.COMPLETED]: [],
  [UpgradeRequestStatusEnum.CANCELLED]: [],
};

export const OWNER_CANCELLABLE_STATUSES = [
  UpgradeRequestStatusEnum.PENDING,
  UpgradeRequestStatusEnum.CONTACTED,
  UpgradeRequestStatusEnum.NEGOTIATING,
];

export const isUpgradeStatusTransitionAllowed = (fromStatus, toStatus) => {
  if (fromStatus === toStatus) return true;
  const allowed = ALLOWED_UPGRADE_STATUS_TRANSITIONS[fromStatus] || [];
  return allowed.includes(toStatus);
};

/**
 * Strips Super Admin private internal notes before sending any upgrade request to an Owner.
 */
export const serializeUpgradeRequestForOwner = (doc) => {
  if (!doc) return null;
  const obj = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
  delete obj.internalNotes;
  delete obj.assignedAdminId;
  if (Array.isArray(obj.statusHistory)) {
    obj.statusHistory = obj.statusHistory.map((h) => ({
      fromStatus: h.fromStatus,
      toStatus: h.toStatus,
      changedAt: h.changedAt,
    }));
  }
  return obj;
};

const safeNotifyAdmins = async (reqDoc) => {
  try {
    await notifySuperAdmins({
      type: NotificationTypeEnum.SUBSCRIPTION_UPGRADE_REQUEST,
      alertKey: `upgrade_req:${reqDoc._id}`,
      title: `New Subscription Upgrade Request (${reqDoc.referenceNumber})`,
      titleAr: `طلب ترقية اشتراك جديد (${reqDoc.referenceNumber})`,
      message: `${reqDoc.ownerSnapshot?.pharmacyName || reqDoc.ownerSnapshot?.fullName} requested upgrade to "${reqDoc.requestedPlanSnapshot?.name}". Preferred contact: ${reqDoc.preferredContactMethod}.`,
      messageAr: `طلبت صيدلية "${reqDoc.ownerSnapshot?.pharmacyName || reqDoc.ownerSnapshot?.fullName}" الترقية إلى باقة "${reqDoc.requestedPlanSnapshot?.name}". وسيلة التواصل المفضلة: ${reqDoc.preferredContactMethod}.`,
      severity: "info",
      actionUrl: "/admin/subscriptions?tab=requests",
      entityType: "subscription_upgrade_request",
      entityId: reqDoc._id,
      metadata: {
        referenceNumber: reqDoc.referenceNumber,
        ownerId: String(reqDoc.ownerId),
        requestedPlanName: reqDoc.requestedPlanSnapshot?.name,
        preferredContactMethod: reqDoc.preferredContactMethod,
      },
    });
  } catch (err) {
    console.error("[upgradeRequest] Admin in-app notification failed:", err.message);
  }

  // Optional non-blocking email alert to configured sales/support email when SMTP is active
  if (SMTP_HOST) {
    try {
      const platform = await getPlatformSettings();
      const contact = buildAdminPlatformContactDto(platform);
      const targetEmail = contact.salesEmail || contact.supportEmail;
      if (targetEmail) {
        await sendEmail({
          to: targetEmail,
          subject: `[New Life Pharmacy] Upgrade Request ${reqDoc.referenceNumber} — ${reqDoc.requestedPlanSnapshot?.name}`,
          text: `Pharmacy: ${reqDoc.ownerSnapshot?.pharmacyName}\nOwner: ${reqDoc.ownerSnapshot?.fullName} (${reqDoc.ownerSnapshot?.email})\nRequested Plan: ${reqDoc.requestedPlanSnapshot?.name}\nPreferred Contact: ${reqDoc.preferredContactMethod} (${reqDoc.preferredContactValue || "—"})\nMessage: ${reqDoc.ownerMessage || "—"}`,
          html: `<p><strong>Reference:</strong> ${reqDoc.referenceNumber}</p><p><strong>Pharmacy:</strong> ${reqDoc.ownerSnapshot?.pharmacyName}</p><p><strong>Owner:</strong> ${reqDoc.ownerSnapshot?.fullName} (${reqDoc.ownerSnapshot?.email})</p><p><strong>Requested Plan:</strong> ${reqDoc.requestedPlanSnapshot?.name}</p><p><strong>Preferred Contact:</strong> ${reqDoc.preferredContactMethod} (${reqDoc.preferredContactValue || "—"})</p>`,
        });
      }
    } catch (err) {
      console.error("[upgradeRequest] Optional admin email failed:", err.message);
    }
  }
};

export const createUpgradeRequest = async (input, actor, ip) => {
  const ownerId = actor.ownerId;

  const existingActive = await SubscriptionUpgradeRequestModel.findOne({
    ownerId,
    status: { $in: ACTIVE_UPGRADE_REQUEST_STATUSES },
  })
    .select("referenceNumber status requestedPlanSnapshot")
    .lean();

  if (existingActive) {
    throw ConflictException({
      message: `You already have an active upgrade request (${existingActive.referenceNumber}). Please cancel it before submitting a new request.`,
      issues: { activeReferenceNumber: existingActive.referenceNumber },
    });
  }

  const [owner, tenantSettings, branchCount, latestSub, requestedPlan] =
    await Promise.all([
      UserModel.findOne({ _id: ownerId, role: RoleEnum.OWNER })
        .select("fullName email phone")
        .lean(),
      SettingModel.findOne({ scope: "tenant", ownerId })
        .select("businessName businessPhone")
        .lean(),
      PharmacyModel.countDocuments({ ownerId }),
      SubscriptionModel.findOne({ ownerId }).sort({ createdAt: -1 }).lean(),
      SubscriptionPlanModel.findById(input.requestedPlanId).lean(),
    ]);

  if (!owner) {
    throw NotFoundException({ message: "Pharmacy owner account not found" });
  }
  if (
    !requestedPlan ||
    requestedPlan.status !== SubscriptionPlanStatusEnum.ACTIVE
  ) {
    throw BadRequestException({
      message: "Selected subscription plan is not available",
    });
  }

  const seq = await nextSequence("upgrade_request");
  const referenceNumber = `UPG-${String(seq).padStart(6, "0")}`;

  const defaultContactValue =
    input.preferredContactMethod === "email"
      ? owner.email
      : owner.phone || tenantSettings?.businessPhone || null;

  let created;
  try {
    const [doc] = await SubscriptionUpgradeRequestModel.create([
      {
        referenceNumber,
        ownerId,
        requestedBy: actor._id,
        ownerSnapshot: {
          fullName: owner.fullName,
          email: owner.email,
          phone: owner.phone || tenantSettings?.businessPhone || null,
          pharmacyName: tenantSettings?.businessName || owner.fullName,
          branchCount,
        },
        currentSubscriptionId: latestSub?._id || null,
        currentPlanSnapshot: latestSub?.planSnapshot
          ? {
              planId: latestSub.planId || null,
              name: latestSub.planSnapshot.name,
              code: latestSub.planSnapshot.code,
              priceMinor: latestSub.planSnapshot.priceMinor,
              currency: latestSub.planSnapshot.currency,
              durationDays: latestSub.planSnapshot.durationDays,
            }
          : null,
        requestedPlanId: requestedPlan._id,
        requestedPlanSnapshot: {
          planId: requestedPlan._id,
          name: requestedPlan.name,
          code: requestedPlan.code,
          priceMinor: requestedPlan.priceMinor,
          currency: requestedPlan.currency,
          durationDays: requestedPlan.durationDays,
        },
        requestedDurationDays:
          input.requestedDurationDays ?? requestedPlan.durationDays,
        preferredContactMethod: input.preferredContactMethod,
        preferredContactValue:
          input.preferredContactValue?.trim() || defaultContactValue,
        preferredContactTime: input.preferredContactTime?.trim() || null,
        ownerMessage: input.ownerMessage?.trim() || null,
        status: UpgradeRequestStatusEnum.PENDING,
        statusHistory: [
          {
            fromStatus: null,
            toStatus: UpgradeRequestStatusEnum.PENDING,
            changedBy: actor._id,
            changedAt: new Date(),
          },
        ],
      },
    ]);
    created = doc.toObject();
  } catch (err) {
    if (err?.code === 11000) {
      throw ConflictException({
        message:
          "You already have an active upgrade request. Please cancel the existing request before submitting another.",
      });
    }
    throw err;
  }

  await logActivity({
    userId: actor._id,
    ownerId,
    action: ActivityActionEnum.UPGRADE_REQUEST_CREATED,
    entityType: "subscription_upgrade_request",
    entityId: created._id,
    newValues: {
      referenceNumber: created.referenceNumber,
      requestedPlanCode: requestedPlan.code,
      requestedPlanName: requestedPlan.name,
      preferredContactMethod: created.preferredContactMethod,
    },
    ip,
  });

  await safeNotifyAdmins(created);
  return serializeUpgradeRequestForOwner(created);
};

export const listMyUpgradeRequests = async (ownerId, query = {}) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "status"],
    defaultSort: "createdAt:desc",
  });
  const filter = {
    ownerId,
    ...(query.status ? { status: query.status } : {}),
  };
  const [rows, total] = await Promise.all([
    SubscriptionUpgradeRequestModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .lean(),
    SubscriptionUpgradeRequestModel.countDocuments(filter),
  ]);
  const activeRequest =
    rows.find((r) => ACTIVE_UPGRADE_REQUEST_STATUSES.includes(r.status)) ||
    (await SubscriptionUpgradeRequestModel.findOne({
      ownerId,
      status: { $in: ACTIVE_UPGRADE_REQUEST_STATUSES },
    }).lean());

  return {
    count: rows.length,
    data: rows.map(serializeUpgradeRequestForOwner),
    activeRequest: serializeUpgradeRequestForOwner(activeRequest),
    meta: buildMeta({ ...p, total }),
  };
};

export const cancelMyUpgradeRequest = async (id, reason, actor, ip) => {
  const reqDoc = await SubscriptionUpgradeRequestModel.findOne({
    _id: id,
    ownerId: actor.ownerId,
  });
  if (!reqDoc) {
    throw NotFoundException({ message: "Upgrade request not found" });
  }
  if (!OWNER_CANCELLABLE_STATUSES.includes(reqDoc.status)) {
    throw BadRequestException({
      message: `Cannot cancel upgrade request in "${reqDoc.status}" status`,
    });
  }

  const prevStatus = reqDoc.status;
  reqDoc.status = UpgradeRequestStatusEnum.CANCELLED;
  reqDoc.resolvedAt = new Date();
  reqDoc.statusHistory.push({
    fromStatus: prevStatus,
    toStatus: UpgradeRequestStatusEnum.CANCELLED,
    changedBy: actor._id,
    note: reason?.trim() || "Cancelled by pharmacy owner",
    changedAt: new Date(),
  });
  await reqDoc.save();

  await logActivity({
    userId: actor._id,
    ownerId: actor.ownerId,
    action: ActivityActionEnum.UPGRADE_REQUEST_CANCELLED,
    entityType: "subscription_upgrade_request",
    entityId: reqDoc._id,
    oldValues: { status: prevStatus },
    newValues: { status: reqDoc.status },
    reason,
    ip,
  });

  return serializeUpgradeRequestForOwner(reqDoc);
};

export const listAdminUpgradeRequests = async (query = {}) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "updatedAt", "status"],
    defaultSort: "createdAt:desc",
  });
  const filter = {};
  if (query.status) filter.status = query.status;
  if (query.requestedPlanId) filter.requestedPlanId = query.requestedPlanId;
  if (query.assignedAdminId) filter.assignedAdminId = query.assignedAdminId;
  if (query.from || query.to) {
    filter.createdAt = {};
    if (query.from) filter.createdAt.$gte = new Date(query.from);
    if (query.to) filter.createdAt.$lte = new Date(query.to);
  }
  if (query.search) {
    const rx = new RegExp(
      query.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      "i",
    );
    filter.$or = [
      { referenceNumber: rx },
      { "ownerSnapshot.pharmacyName": rx },
      { "ownerSnapshot.fullName": rx },
      { "ownerSnapshot.email": rx },
      { "requestedPlanSnapshot.name": rx },
    ];
  }

  const [data, total, summaryAgg] = await Promise.all([
    SubscriptionUpgradeRequestModel.find(filter)
      .populate("assignedAdminId", "fullName email")
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .lean(),
    SubscriptionUpgradeRequestModel.countDocuments(filter),
    SubscriptionUpgradeRequestModel.aggregate([
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
  ]);

  const summary = Object.fromEntries(
    Object.values(UpgradeRequestStatusEnum).map((s) => [s, 0]),
  );
  for (const row of summaryAgg) {
    summary[row._id] = row.count;
  }

  return {
    count: data.length,
    data,
    summary,
    meta: buildMeta({ ...p, total }),
  };
};

export const getAdminUpgradeRequestById = async (id) => {
  const doc = await SubscriptionUpgradeRequestModel.findById(id)
    .populate("assignedAdminId", "fullName email")
    .populate("internalNotes.authorId", "fullName email")
    .populate("statusHistory.changedBy", "fullName role")
    .lean();
  if (!doc) throw NotFoundException({ message: "Upgrade request not found" });
  return doc;
};

export const updateAdminUpgradeRequest = async (id, patch, actor, ip) => {
  const doc = await SubscriptionUpgradeRequestModel.findById(id);
  if (!doc) throw NotFoundException({ message: "Upgrade request not found" });

  const oldValues = {
    status: doc.status,
    assignedAdminId: doc.assignedAdminId,
    ownerVisibleNote: doc.ownerVisibleNote,
  };

  let statusChanged = false;
  if (patch.status && patch.status !== doc.status) {
    if (!isUpgradeStatusTransitionAllowed(doc.status, patch.status)) {
      throw BadRequestException({
        message: `Invalid status transition from "${doc.status}" to "${patch.status}"`,
      });
    }
    doc.statusHistory.push({
      fromStatus: doc.status,
      toStatus: patch.status,
      changedBy: actor._id,
      note: patch.ownerVisibleNote || patch.internalNote || null,
      changedAt: new Date(),
    });
    doc.status = patch.status;
    statusChanged = true;
    if (
      [
        UpgradeRequestStatusEnum.COMPLETED,
        UpgradeRequestStatusEnum.REJECTED,
        UpgradeRequestStatusEnum.CANCELLED,
      ].includes(patch.status)
    ) {
      doc.resolvedAt = new Date();
    }
  }

  if (patch.assignedAdminId !== undefined) {
    doc.assignedAdminId = patch.assignedAdminId;
  }
  if (patch.ownerVisibleNote !== undefined) {
    doc.ownerVisibleNote = patch.ownerVisibleNote;
  }
  if (patch.internalNote) {
    doc.internalNotes.push({
      note: patch.internalNote,
      authorId: actor._id,
      createdAt: new Date(),
    });
  }

  await doc.save();

  await logActivity({
    userId: actor._id,
    ownerId: doc.ownerId,
    action: ActivityActionEnum.UPGRADE_REQUEST_UPDATED,
    entityType: "subscription_upgrade_request",
    entityId: doc._id,
    oldValues,
    newValues: {
      status: doc.status,
      assignedAdminId: doc.assignedAdminId,
      addedInternalNote: Boolean(patch.internalNote),
      ownerVisibleNote: doc.ownerVisibleNote,
    },
    ip,
  });

  if (
    statusChanged &&
    [
      UpgradeRequestStatusEnum.CONTACTED,
      UpgradeRequestStatusEnum.APPROVED,
      UpgradeRequestStatusEnum.REJECTED,
      UpgradeRequestStatusEnum.COMPLETED,
    ].includes(doc.status)
  ) {
    try {
      await notifyOwner({
        ownerId: doc.ownerId,
        type: NotificationTypeEnum.SUBSCRIPTION_UPGRADE_REQUEST,
        preferenceKey: "subscriptionAlerts",
        alertKey: `upgrade_req_status:${doc._id}:${doc.status}`,
        title: `Upgrade Request ${doc.referenceNumber} Updated — ${doc.status}`,
        titleAr: `تحديث طلب الترقية ${doc.referenceNumber}`,
        message: `Your upgrade request for "${doc.requestedPlanSnapshot?.name}" is now "${doc.status}".${doc.ownerVisibleNote ? ` Note: ${doc.ownerVisibleNote}` : ""}`,
        messageAr: `أصبحت حالة طلب الترقية لباقة "${doc.requestedPlanSnapshot?.name}" هي "${doc.status}".${doc.ownerVisibleNote ? ` ملاحظة: ${doc.ownerVisibleNote}` : ""}`,
        severity:
          doc.status === UpgradeRequestStatusEnum.REJECTED ? "warning" : "info",
        actionUrl: "/owner/subscription",
        entityType: "subscription_upgrade_request",
        entityId: doc._id,
      });
    } catch (err) {
      console.error("[upgradeRequest] Owner status notification failed:", err.message);
    }
  }

  return getAdminUpgradeRequestById(doc._id);
};

/**
 * Manual cash fulfillment bridge: creates the new Subscription + Cash Collection
 * via existing `assignSubscriptionWithCash` and atomically marks the request completed.
 * Zero online payment gateway involved.
 */
export const fulfillAdminUpgradeRequest = async (
  id,
  input,
  voucherFile,
  actor,
  ip,
) => {
  const doc = await SubscriptionUpgradeRequestModel.findById(id);
  if (!doc) throw NotFoundException({ message: "Upgrade request not found" });

  if (
    [
      UpgradeRequestStatusEnum.COMPLETED,
      UpgradeRequestStatusEnum.REJECTED,
      UpgradeRequestStatusEnum.CANCELLED,
    ].includes(doc.status)
  ) {
    throw BadRequestException({
      message: `Cannot fulfill upgrade request in "${doc.status}" status`,
    });
  }

  const targetPlanId = input.planId || doc.requestedPlanId;
  const result = await runInTransaction(async (session) => {
    const subRes = await assignSubscriptionWithCash(
      {
        ownerId: doc.ownerId,
        planId: targetPlanId,
        startsAt: input.startsAt,
        amountMinor: input.amountMinor,
        collectedAt: input.collectedAt,
        referenceNote:
          input.referenceNote || `Fulfilled upgrade request ${doc.referenceNumber}`,
      },
      voucherFile,
      actor,
      ip,
      { session },
    );

    const prevStatus = doc.status;
    doc.status = UpgradeRequestStatusEnum.COMPLETED;
    doc.linkedSubscriptionId = subRes.subscription?._id || null;
    doc.resolvedAt = new Date();
    if (input.ownerVisibleNote) {
      doc.ownerVisibleNote = input.ownerVisibleNote;
    }
    doc.statusHistory.push({
      fromStatus: prevStatus,
      toStatus: UpgradeRequestStatusEnum.COMPLETED,
      changedBy: actor._id,
      note: `Cash subscription activated (${subRes.cashCollection?.receiptNumber || ""})`,
      changedAt: new Date(),
    });
    await doc.save({ session });

    return {
      request: doc.toObject(),
      subscription: subRes.subscription,
      cashCollection: subRes.cashCollection,
    };
  });

  await logActivity({
    userId: actor._id,
    ownerId: doc.ownerId,
    action: ActivityActionEnum.UPGRADE_REQUEST_FULFILLED,
    entityType: "subscription_upgrade_request",
    entityId: doc._id,
    newValues: {
      referenceNumber: doc.referenceNumber,
      linkedSubscriptionId: result.subscription?._id,
      receiptNumber: result.cashCollection?.receiptNumber,
    },
    ip,
  });

  return result;
};
