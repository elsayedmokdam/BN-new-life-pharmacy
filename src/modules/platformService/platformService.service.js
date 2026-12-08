import { existsSync } from "node:fs";
import {
  ActivityActionEnum,
  FileCategoryEnum,
  NotificationTypeEnum,
  PlatformServicePlacementEnum,
  RoleEnum,
  ServiceRequestSourceEnum,
  ServiceRequestStatusEnum,
  UserStatusEnum,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { runInTransaction } from "../../common/services/db.transaction.js";
import { notifyOwner } from "../../common/services/notification.service.js";
import {
  buildMeta,
  combineDateTime,
  escapeRegex,
  parsePagination,
  toObjectId,
} from "../../common/utils/index.js";
import {
  FileModel,
  nextSequence,
  NotificationModel,
  PharmacyModel,
  PlatformServiceModel,
  ServiceRequestModel,
  SettingModel,
  UserModel,
} from "../../DB/models/index.js";
import {
  resolvePrivateFilePath,
  savePrivateFile,
} from "../../middleware/uploadFiles.middleware.js";
import {
  buildServiceSnapshot,
  canTransitionServiceRequestStatus,
  OWNER_CANCELLABLE_SERVICE_STATUSES,
  serializePublicService,
  serializeServiceRequestForOwner,
  slugifyServiceName,
  validateServicePricing,
} from "./platformService.helper.js";

/**
 * Deduplicated Super Admin notification helper (never throws, uses per-admin alertKey).
 */
const notifySuperAdminsDeduped = async ({
  alertKeyBase,
  type,
  title,
  titleAr,
  message,
  messageAr,
  severity = "info",
  actionUrl = "/admin/service-requests",
  entityType = "ServiceRequest",
  entityId,
}) => {
  try {
    const admins = await UserModel.find({
      role: RoleEnum.SUPER_ADMIN,
      status: UserStatusEnum.ACTIVE,
    })
      .select("_id")
      .lean();
    for (const admin of admins) {
      const alertKey = `${alertKeyBase}:${String(admin._id)}`;
      const exists = await NotificationModel.findOne({
        userId: admin._id,
        alertKey,
      }).lean();
      if (exists) continue;
      await NotificationModel.create({
        userId: admin._id,
        ownerId: null,
        type,
        title,
        titleAr: titleAr ?? title,
        message,
        messageAr: messageAr ?? message,
        severity,
        alertKey,
        actionUrl,
        entityType,
        entityId,
      });
    }
  } catch (err) {
    console.error("notifySuperAdminsDeduped failed:", err?.message || err);
  }
};

const populateAdminRequestQuery = (q) =>
  q
    .populate("ownerId", "fullName email phone status")
    .populate("branchId", "name address phone")
    .populate("assignedAdminId", "fullName email")
    .populate("cancelledBy", "fullName role")
    .populate("leadLinkedBy", "fullName");

const generateUniqueSlug = async (nameEn, excludeId = null) => {
  const base = slugifyServiceName(nameEn);
  let candidate = base;
  let suffix = 1;
  while (
    await PlatformServiceModel.exists({
      slug: candidate,
      ...(excludeId ? { _id: { $ne: excludeId } } : {}),
    })
  ) {
    suffix += 1;
    candidate = `${base}-${suffix}`;
  }
  return candidate;
};

/* ========================================================================== *
 *  PUBLIC (UNAUTHENTICATED — LOGIN PAGE) SERVICES & LEADS                    *
 * ========================================================================== */

export const listPublicLoginServices = async (query = {}) => {
  const filter = {
    isActive: true,
    isPublished: true,
    isArchived: false,
    displayPlacements: PlatformServicePlacementEnum.OWNER_LOGIN_PAGE,
  };
  if (typeof query.category === "string" && query.category.trim()) {
    filter.category = query.category.trim();
  }

  const rows = await PlatformServiceModel.find(filter)
    .sort({ isFeatured: -1, sortOrder: 1, createdAt: -1 })
    .limit(24)
    .lean();

  return rows.map(serializePublicService);
};

export const servePublicServiceImage = async (fileId, res) => {
  const file = await FileModel.findById(fileId).lean();
  if (!file || file.category !== FileCategoryEnum.PLATFORM_SERVICE_IMAGE) {
    throw NotFoundException({ message: "Service image not found" });
  }
  const linkedPublished = await PlatformServiceModel.exists({
    imageFileId: file._id,
    isActive: true,
    isPublished: true,
    isArchived: false,
    displayPlacements: PlatformServicePlacementEnum.OWNER_LOGIN_PAGE,
  });
  if (!linkedPublished) {
    throw NotFoundException({ message: "Service image not found" });
  }

  const fullPath = resolvePrivateFilePath(file);
  if (!existsSync(fullPath)) {
    throw NotFoundException({ message: "Image file missing on storage" });
  }

  res.setHeader("Content-Type", file.mimeType);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", "inline");
  res.setHeader("Cache-Control", "public, max-age=600");
  return res.sendFile(fullPath);
};

export const createPublicServiceLead = async (input, ip) => {
  // Honeypot anti-spam trap: silently reject bot submissions filling hidden `website` field
  if (input.website && String(input.website).trim().length > 0) {
    throw BadRequestException({ message: "Invalid submission" });
  }

  const serviceIds = [...new Set(input.items.map((i) => i.serviceId))];
  const services = await PlatformServiceModel.find({
    _id: { $in: serviceIds },
    isActive: true,
    isPublished: true,
    isArchived: false,
    displayPlacements: PlatformServicePlacementEnum.OWNER_LOGIN_PAGE,
  }).lean();
  const svcMap = new Map(services.map((s) => [String(s._id), s]));

  const requestItems = input.items.map((it) => {
    const svc = svcMap.get(String(it.serviceId));
    if (!svc) {
      throw NotFoundException({
        message: "One or more requested public services are unavailable",
      });
    }
    return {
      serviceId: svc._id,
      quantity: svc.allowQuantity === false ? 1 : Math.max(1, it.quantity ?? 1),
      notes: it.notes ?? "",
      serviceSnapshot: buildServiceSnapshot(svc),
    };
  });

  const seq = await nextSequence("service_request:global");
  const year = new Date().getUTCFullYear();
  const requestNumber = `SRV-${year}-${String(seq).padStart(6, "0")}`;

  const doc = await ServiceRequestModel.create({
    requestNumber,
    source: ServiceRequestSourceEnum.PUBLIC_LEAD,
    // NEVER auto-associate public leads with an existing tenant
    ownerId: null,
    tenantId: null,
    leadContactName: input.contactName,
    leadPhone: input.phone,
    leadEmail: input.email || "",
    leadPharmacyName: input.pharmacyName,
    leadLocation: input.location,
    address: input.location,
    preferredContactTime: input.preferredContactTime || "",
    additionalDetails: input.additionalDetails || "",
    items: requestItems,
    status: ServiceRequestStatusEnum.NEW_REQUEST,
    activities: [
      {
        action: "public_lead_submitted",
        fromStatus: null,
        toStatus: ServiceRequestStatusEnum.NEW_REQUEST,
        message: `Public visitor submitted service inquiry for ${requestItems.length} service(s).`,
        isInternal: false,
        actorId: null,
        actorName: input.contactName,
        actorRole: "public_visitor",
      },
    ],
  });

  await notifySuperAdminsDeduped({
    alertKeyBase: `service_lead:${String(doc._id)}:created`,
    type: NotificationTypeEnum.SERVICE_LEAD_CREATED,
    title: `New Public Service Lead ${requestNumber}`,
    titleAr: `طلب خدمة جديد من زائر ${requestNumber}`,
    message: `${input.contactName} (${input.pharmacyName}) requested ${requestItems.map((i) => i.serviceSnapshot.nameEn).join(", ")}.`,
    messageAr: `قام ${input.contactName} (${input.pharmacyName}) بطلب: ${requestItems.map((i) => i.serviceSnapshot.nameAr).join("، ")}.`,
    severity: "info",
    entityId: doc._id,
  });

  await logActivity({
    userId: null,
    ownerId: null,
    action: ActivityActionEnum.SERVICE_LEAD_CREATED,
    entityType: "ServiceRequest",
    entityId: doc._id,
    newValues: {
      requestNumber,
      source: ServiceRequestSourceEnum.PUBLIC_LEAD,
      pharmacyName: input.pharmacyName,
      serviceCount: requestItems.length,
    },
    ip,
  });

  return {
    requestNumber: doc.requestNumber,
    status: doc.status,
    source: doc.source,
    createdAt: doc.createdAt,
  };
};

/* ========================================================================== *
 *  OWNER-FACING MARKETPLACE & MY SERVICE REQUESTS (STRICTLY OWNER-ONLY)      *
 * ========================================================================== */

export const listOwnerServices = async (query = {}) => {
  const p = parsePagination(query, {
    sortable: ["sortOrder", "createdAt", "nameEn"],
    defaultSort: "sortOrder:asc",
    maxLimit: 100,
  });
  const filter = {
    isActive: true,
    isPublished: true,
    isArchived: false,
  };
  if (typeof query.category === "string" && query.category.trim()) {
    filter.category = query.category.trim();
  }
  if (query.placement) filter.displayPlacements = query.placement;
  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i");
    filter.$or = [
      { nameEn: rx },
      { nameAr: rx },
      { shortDescriptionEn: rx },
      { shortDescriptionAr: rx },
    ];
  }

  const [rows, total] = await Promise.all([
    PlatformServiceModel.find(filter)
      .sort({ isFeatured: -1, sortOrder: 1, createdAt: -1 })
      .skip(p.skip)
      .limit(p.limit)
      .lean(),
    PlatformServiceModel.countDocuments(filter),
  ]);

  return {
    count: rows.length,
    data: rows.map(serializePublicService),
    meta: buildMeta({ ...p, total }),
  };
};

export const getOwnerServiceById = async (id) => {
  const svc = await PlatformServiceModel.findOne({
    _id: id,
    isActive: true,
    isPublished: true,
    isArchived: false,
  }).lean();
  if (!svc) throw NotFoundException({ message: "Platform service not found" });
  return serializePublicService(svc);
};

export const createOwnerServiceRequest = async (
  input,
  uploadedFiles = [],
  user,
  ip,
) => {
  // Idempotent replay check scoped strictly to authenticated ownerId
  if (input.idempotencyKey) {
    const existing = await ServiceRequestModel.findOne({
      ownerId: user.ownerId,
      idempotencyKey: input.idempotencyKey,
    }).lean();
    if (existing) return serializeServiceRequestForOwner(existing);
  }

  // Derive ALL owner & tenant identity strictly from trusted DB records (never client payload)
  const [ownerDoc, tenantSettings, branchDoc] = await Promise.all([
    UserModel.findById(user._id).select("fullName email phone").lean(),
    SettingModel.findOne({ scope: "tenant", ownerId: user.ownerId })
      .select("displayName businessName businessAddress businessPhone")
      .lean(),
    input.branchId
      ? PharmacyModel.findOne({
          _id: input.branchId,
          ownerId: user.ownerId,
        })
          .select("name address phone")
          .lean()
      : Promise.resolve(null),
  ]);

  if (!ownerDoc) throw NotFoundException({ message: "Owner account not found" });
  if (input.branchId && !branchDoc) {
    throw ForbiddenException({
      message: "Selected branch does not belong to your pharmacy",
    });
  }

  const serviceIds = [...new Set(input.items.map((i) => i.serviceId))];
  const services = await PlatformServiceModel.find({
    _id: { $in: serviceIds },
    isActive: true,
    isPublished: true,
    isArchived: false,
  }).lean();
  const svcMap = new Map(services.map((s) => [String(s._id), s]));

  const requestItems = input.items.map((it) => {
    const svc = svcMap.get(String(it.serviceId));
    if (!svc) {
      throw NotFoundException({
        message: "One or more selected services are not currently available",
      });
    }
    return {
      serviceId: svc._id,
      quantity: svc.allowQuantity === false ? 1 : Math.max(1, it.quantity ?? 1),
      notes: it.notes ?? "",
      serviceSnapshot: buildServiceSnapshot(svc),
    };
  });

  const pharmacyName =
    tenantSettings?.displayName ||
    tenantSettings?.businessName ||
    branchDoc?.name ||
    ownerDoc.fullName;

  const seq = await nextSequence("service_request:global");
  const year = new Date().getUTCFullYear();
  const requestNumber = `SRV-${year}-${String(seq).padStart(6, "0")}`;

  const created = await runInTransaction(async (session) => {
    const attachmentFileIds = [];
    for (const file of uploadedFiles ?? []) {
      const saved = await savePrivateFile({
        file,
        category: FileCategoryEnum.SERVICE_REQUEST_ATTACHMENT,
        subDir: "service_requests",
        ownerId: user.ownerId,
        uploadedBy: user._id,
        session,
      });
      attachmentFileIds.push(saved._id);
    }

    const [doc] = await ServiceRequestModel.create(
      [
        {
          requestNumber,
          source: ServiceRequestSourceEnum.AUTHENTICATED_OWNER,
          ownerId: user.ownerId,
          tenantId: user.ownerId,
          ownerNameSnapshot: ownerDoc.fullName || "",
          pharmacyNameSnapshot: pharmacyName || "",
          ownerEmailSnapshot: ownerDoc.email || "",
          ownerPhoneSnapshot:
            ownerDoc.phone || tenantSettings?.businessPhone || "",
          branchId: branchDoc?._id ?? null,
          branchNameSnapshot: branchDoc?.name || "",
          branchAddressSnapshot: branchDoc?.address || "",
          items: requestItems,
          address:
            input.address ||
            branchDoc?.address ||
            tenantSettings?.businessAddress ||
            "",
          alternativePhone: input.alternativePhone || "",
          preferredContactTime: input.preferredContactTime || "",
          additionalDetails: input.additionalDetails || "",
          attachmentFileIds,
          idempotencyKey: input.idempotencyKey ?? null,
          status: ServiceRequestStatusEnum.NEW_REQUEST,
          activities: [
            {
              action: "request_created",
              fromStatus: null,
              toStatus: ServiceRequestStatusEnum.NEW_REQUEST,
              message: `Submitted service request for ${requestItems.length} service(s).`,
              isInternal: false,
              actorId: user._id,
              actorName: ownerDoc.fullName || "",
              actorRole: RoleEnum.OWNER,
              attachmentFileIds,
            },
          ],
        },
      ],
      { session },
    );

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: branchDoc?._id ?? null,
      action: ActivityActionEnum.SERVICE_REQUEST_CREATED,
      entityType: "ServiceRequest",
      entityId: doc._id,
      newValues: {
        requestNumber,
        serviceCount: requestItems.length,
        services: requestItems.map((i) => i.serviceSnapshot.nameEn),
      },
      ip,
      session,
    });

    return doc.toObject();
  });

  // Deduplicated notifications for both Owner (confirmation) and Super Admins
  await Promise.all([
    notifyOwner({
      ownerId: user.ownerId,
      branchId: branchDoc?._id ?? null,
      type: NotificationTypeEnum.SERVICE_REQUEST_CREATED,
      title: `Service Request Received (${requestNumber})`,
      titleAr: `تم استلام طلب الخدمة (${requestNumber})`,
      message: `Your request for ${requestItems.map((i) => i.serviceSnapshot.nameEn).join(", ")} has been received by our team.`,
      messageAr: `تم استلام طلبك بنجاح لـ: ${requestItems.map((i) => i.serviceSnapshot.nameAr).join("، ")}. سيتواصل معك فريق المنصة قريباً.`,
      alertKey: `service_req:${String(created._id)}:owner_received`,
      actionUrl: "/owner/service-requests",
      entityType: "ServiceRequest",
      entityId: created._id,
    }),
    notifySuperAdminsDeduped({
      alertKeyBase: `service_req:${String(created._id)}:admin_created`,
      type: NotificationTypeEnum.SERVICE_REQUEST_CREATED,
      title: `New Service Request ${requestNumber}`,
      titleAr: `طلب خدمة جديد ${requestNumber}`,
      message: `${ownerDoc.fullName} (${pharmacyName}) requested ${requestItems.map((i) => i.serviceSnapshot.nameEn).join(", ")}.`,
      messageAr: `قدّم ${ownerDoc.fullName} (${pharmacyName}) طلب خدمة لـ: ${requestItems.map((i) => i.serviceSnapshot.nameAr).join("، ")}.`,
      entityId: created._id,
    }),
  ]);

  return serializeServiceRequestForOwner(created);
};

export const listOwnerServiceRequests = async (query = {}, user) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "status", "updatedAt"],
    defaultSort: "createdAt:desc",
  });
  const filter = { ownerId: user.ownerId };
  if (query.status) filter.status = query.status;
  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i");
    filter.$or = [
      { requestNumber: rx },
      { "items.serviceSnapshot.nameEn": rx },
      { "items.serviceSnapshot.nameAr": rx },
    ];
  }

  const [rows, total] = await Promise.all([
    ServiceRequestModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .lean(),
    ServiceRequestModel.countDocuments(filter),
  ]);

  return {
    count: rows.length,
    data: rows.map(serializeServiceRequestForOwner),
    meta: buildMeta({ ...p, total }),
  };
};

export const getOwnerServiceRequestById = async (id, user) => {
  const doc = await ServiceRequestModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  }).lean();
  if (!doc) throw NotFoundException({ message: "Service request not found" });
  return serializeServiceRequestForOwner(doc);
};

export const cancelOwnerServiceRequest = async (id, { reason }, user, ip) => {
  const doc = await ServiceRequestModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!doc) throw NotFoundException({ message: "Service request not found" });
  if (!OWNER_CANCELLABLE_SERVICE_STATUSES.has(doc.status)) {
    throw BadRequestException({
      message: `Requests in status '${doc.status}' can no longer be cancelled directly`,
    });
  }

  const prevStatus = doc.status;
  doc.status = ServiceRequestStatusEnum.CANCELLED;
  doc.cancellationReason = reason;
  doc.cancelledBy = user._id;
  doc.cancelledAt = new Date();
  doc.needsOwnerInfo = false;
  doc.activities.push({
    action: "owner_cancelled",
    fromStatus: prevStatus,
    toStatus: ServiceRequestStatusEnum.CANCELLED,
    message: reason,
    isInternal: false,
    actorId: user._id,
    actorName: user.fullName || doc.ownerNameSnapshot || "",
    actorRole: RoleEnum.OWNER,
  });
  await doc.save();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    action: ActivityActionEnum.SERVICE_REQUEST_CANCELLED,
    entityType: "ServiceRequest",
    entityId: doc._id,
    oldValues: { status: prevStatus },
    newValues: { status: doc.status },
    reason,
    ip,
  });

  await notifySuperAdminsDeduped({
    alertKeyBase: `service_req:${String(doc._id)}:owner_cancelled`,
    type: NotificationTypeEnum.SERVICE_REQUEST_UPDATED,
    title: `Service Request ${doc.requestNumber} Cancelled by Owner`,
    titleAr: `ألغى المالك طلب الخدمة ${doc.requestNumber}`,
    message: `${doc.pharmacyNameSnapshot || doc.ownerNameSnapshot} cancelled request: ${reason}`,
    messageAr: `قام ${doc.pharmacyNameSnapshot || doc.ownerNameSnapshot} بإلغاء الطلب: ${reason}`,
    severity: "warning",
    entityId: doc._id,
  });

  return serializeServiceRequestForOwner(doc);
};

export const submitOwnerAdditionalInfo = async (
  id,
  { message },
  uploadedFiles = [],
  user,
  ip,
) => {
  const updated = await runInTransaction(async (session) => {
    const doc = await ServiceRequestModel.findOne({
      _id: id,
      ownerId: user.ownerId,
    }).session(session);
    if (!doc) throw NotFoundException({ message: "Service request not found" });
    if (
      [
        ServiceRequestStatusEnum.COMPLETED,
        ServiceRequestStatusEnum.REJECTED,
        ServiceRequestStatusEnum.CANCELLED,
      ].includes(doc.status)
    ) {
      throw BadRequestException({
        message: "Cannot submit additional info on a closed request",
      });
    }

    const attachmentFileIds = [];
    for (const file of uploadedFiles ?? []) {
      const saved = await savePrivateFile({
        file,
        category: FileCategoryEnum.SERVICE_REQUEST_ATTACHMENT,
        subDir: "service_requests",
        ownerId: user.ownerId,
        uploadedBy: user._id,
        session,
      });
      attachmentFileIds.push(saved._id);
      doc.attachmentFileIds.push(saved._id);
    }

    doc.needsOwnerInfo = false;
    doc.infoRequestMessage = "";
    doc.activities.push({
      action: "owner_info_submitted",
      fromStatus: doc.status,
      toStatus: doc.status,
      message,
      isInternal: false,
      actorId: user._id,
      actorName: user.fullName || doc.ownerNameSnapshot || "",
      actorRole: RoleEnum.OWNER,
      attachmentFileIds,
    });
    await doc.save({ session });

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      action: ActivityActionEnum.SERVICE_REQUEST_UPDATED,
      entityType: "ServiceRequest",
      entityId: doc._id,
      newValues: {
        requestNumber: doc.requestNumber,
        ownerInfoSubmitted: true,
        attachmentsAdded: attachmentFileIds.length,
      },
      ip,
      session,
    });

    return doc.toObject();
  });

  await notifySuperAdminsDeduped({
    alertKeyBase: `service_req:${String(updated._id)}:owner_reply:${updated.activities.length}`,
    type: NotificationTypeEnum.SERVICE_REQUEST_OWNER_REPLIED,
    title: `Owner Added Details — ${updated.requestNumber}`,
    titleAr: `أضاف المالك معلومات جديدة للطلب ${updated.requestNumber}`,
    message: `${updated.pharmacyNameSnapshot || updated.ownerNameSnapshot}: ${message.slice(0, 180)}`,
    messageAr: `${updated.pharmacyNameSnapshot || updated.ownerNameSnapshot}: ${message.slice(0, 180)}`,
    entityId: updated._id,
  });

  return serializeServiceRequestForOwner(updated);
};

/* ========================================================================== *
 *  SUPER ADMIN — PLATFORM SERVICES CRUD & ARCHIVING                          *
 * ========================================================================== */

export const adminListServices = async (query = {}) => {
  const p = parsePagination(query, {
    sortable: ["sortOrder", "createdAt", "nameEn", "updatedAt"],
    defaultSort: "sortOrder:asc",
    maxLimit: 100,
  });
  const filter = {};
  if (query.includeArchived !== "true") filter.isArchived = false;
  if (typeof query.category === "string" && query.category.trim()) {
    filter.category = query.category.trim();
  }
  if (query.isActive === "true") filter.isActive = true;
  if (query.isActive === "false") filter.isActive = false;
  if (query.isPublished === "true") filter.isPublished = true;
  if (query.isPublished === "false") filter.isPublished = false;
  if (query.placement) filter.displayPlacements = query.placement;
  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i");
    filter.$or = [
      { nameEn: rx },
      { nameAr: rx },
      { shortDescriptionEn: rx },
      { shortDescriptionAr: rx },
      { slug: rx },
    ];
  }

  const [rows, total, refCounts] = await Promise.all([
    PlatformServiceModel.find(filter)
      .sort({ isArchived: 1, sortOrder: 1, createdAt: -1 })
      .skip(p.skip)
      .limit(p.limit)
      .lean(),
    PlatformServiceModel.countDocuments(filter),
    ServiceRequestModel.aggregate([
      { $unwind: "$items" },
      { $group: { _id: "$items.serviceId", count: { $sum: 1 } } },
    ]),
  ]);

  const countMap = new Map(refCounts.map((r) => [String(r._id), r.count]));
  const data = rows.map((r) => ({
    ...r,
    _id: String(r._id),
    imageFileId: r.imageFileId ? String(r.imageFileId) : null,
    requestsCount: countMap.get(String(r._id)) ?? 0,
  }));

  return { count: data.length, data, meta: buildMeta({ ...p, total }) };
};

export const adminCreateService = async (input, imageFile, actor, ip) => {
  const pricing = validateServicePricing({
    pricingMode: input.pricingMode,
    priceMinor: input.priceMinor,
    minPriceMinor: input.minPriceMinor,
    maxPriceMinor: input.maxPriceMinor,
  });

  const slug = await generateUniqueSlug(input.nameEn);

  let imageFileId = null;
  if (imageFile) {
    const saved = await savePrivateFile({
      file: imageFile,
      category: FileCategoryEnum.PLATFORM_SERVICE_IMAGE,
      subDir: "platform_services",
      ownerId: null,
      uploadedBy: actor._id,
    });
    imageFileId = saved._id;
  }

  const doc = await PlatformServiceModel.create({
    ...input,
    ...pricing,
    slug,
    imageFileId,
    isActive: input.isActive ?? true,
    isPublished: input.isPublished ?? false,
    displayPlacements:
      input.displayPlacements !== undefined
        ? input.displayPlacements
        : [
            PlatformServicePlacementEnum.OWNER_SERVICES_PAGE,
            PlatformServicePlacementEnum.OWNER_DASHBOARD,
          ],
    createdBy: actor._id,
    updatedBy: actor._id,
  });

  await logActivity({
    userId: actor._id,
    action: ActivityActionEnum.PLATFORM_SERVICE_CREATED,
    entityType: "PlatformService",
    entityId: doc._id,
    newValues: {
      nameEn: doc.nameEn,
      nameAr: doc.nameAr,
      category: doc.category,
      pricingMode: doc.pricingMode,
      isPublished: doc.isPublished,
    },
    ip,
  });

  return {
    ...doc.toObject(),
    _id: String(doc._id),
    imageFileId: doc.imageFileId ? String(doc.imageFileId) : null,
    requestsCount: 0,
  };
};

export const adminUpdateService = async (id, input, imageFile, actor, ip) => {
  const doc = await PlatformServiceModel.findById(id);
  if (!doc) throw NotFoundException({ message: "Platform service not found" });

  const nextPricingMode = input.pricingMode ?? doc.pricingMode;
  const pricing = validateServicePricing({
    pricingMode: nextPricingMode,
    priceMinor:
      input.priceMinor !== undefined ? input.priceMinor : doc.priceMinor,
    minPriceMinor:
      input.minPriceMinor !== undefined
        ? input.minPriceMinor
        : doc.minPriceMinor,
    maxPriceMinor:
      input.maxPriceMinor !== undefined
        ? input.maxPriceMinor
        : doc.maxPriceMinor,
  });

  const oldValues = {
    nameEn: doc.nameEn,
    isActive: doc.isActive,
    isPublished: doc.isPublished,
    isArchived: doc.isArchived,
    pricingMode: doc.pricingMode,
  };

  const { removeImage, ...rest } = input;
  Object.assign(doc, rest, pricing);

  if (imageFile) {
    const saved = await savePrivateFile({
      file: imageFile,
      category: FileCategoryEnum.PLATFORM_SERVICE_IMAGE,
      subDir: "platform_services",
      ownerId: null,
      uploadedBy: actor._id,
    });
    doc.imageFileId = saved._id;
  } else if (removeImage) {
    doc.imageFileId = null;
  }

  if (input.isArchived === true && !doc.archivedAt) {
    doc.archivedAt = new Date();
    doc.isPublished = false;
    doc.isActive = false;
  } else if (input.isArchived === false) {
    doc.archivedAt = null;
  }

  doc.updatedBy = actor._id;
  await doc.save();

  await logActivity({
    userId: actor._id,
    action: ActivityActionEnum.PLATFORM_SERVICE_UPDATED,
    entityType: "PlatformService",
    entityId: doc._id,
    oldValues,
    newValues: {
      nameEn: doc.nameEn,
      isActive: doc.isActive,
      isPublished: doc.isPublished,
      isArchived: doc.isArchived,
      pricingMode: doc.pricingMode,
    },
    ip,
  });

  return {
    ...doc.toObject(),
    _id: String(doc._id),
    imageFileId: doc.imageFileId ? String(doc.imageFileId) : null,
  };
};

/**
 * Safe Delete-or-Archive Policy:
 * - If the service has ANY historical ServiceRequest references -> archive it (never delete!)
 * - If unreferenced -> permanently delete cleanly
 */
export const adminDeleteOrArchiveService = async (id, actor, ip) => {
  const doc = await PlatformServiceModel.findById(id);
  if (!doc) throw NotFoundException({ message: "Platform service not found" });

  const hasRequests = await ServiceRequestModel.exists({
    "items.serviceId": doc._id,
  });

  if (hasRequests) {
    doc.isArchived = true;
    doc.isActive = false;
    doc.isPublished = false;
    doc.archivedAt = new Date();
    doc.updatedBy = actor._id;
    await doc.save();

    await logActivity({
      userId: actor._id,
      action: ActivityActionEnum.PLATFORM_SERVICE_ARCHIVED,
      entityType: "PlatformService",
      entityId: doc._id,
      reason: "Service archived because historical requests exist",
      newValues: { isArchived: true },
      ip,
    });

    return {
      action: "archived",
      serviceId: String(doc._id),
      message:
        "Service has historical requests and was safely archived instead of deleted.",
    };
  }

  await PlatformServiceModel.deleteOne({ _id: doc._id });

  await logActivity({
    userId: actor._id,
    action: ActivityActionEnum.PLATFORM_SERVICE_DELETED,
    entityType: "PlatformService",
    entityId: doc._id,
    oldValues: { nameEn: doc.nameEn, slug: doc.slug },
    ip,
  });

  return {
    action: "deleted",
    serviceId: String(doc._id),
    message: "Service permanently deleted.",
  };
};

/* ========================================================================== *
 *  SUPER ADMIN — SERVICE REQUESTS MANAGEMENT                                 *
 * ========================================================================== */

export const adminListServiceRequests = async (query = {}) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "status", "followUpDate", "updatedAt"],
    defaultSort: "createdAt:desc",
  });

  const filter = {};
  if (query.status) filter.status = query.status;
  if (query.source) filter.source = query.source;
  if (query.category) filter["items.serviceSnapshot.category"] = query.category;
  if (query.assignedAdminId) {
    filter.assignedAdminId = toObjectId(query.assignedAdminId);
  }
  if (query.ownerId) filter.ownerId = toObjectId(query.ownerId);
  if (query.needsFollowUp === "true") {
    filter.followUpDate = { $lte: new Date() };
    filter.status = {
      $nin: [
        ServiceRequestStatusEnum.COMPLETED,
        ServiceRequestStatusEnum.REJECTED,
        ServiceRequestStatusEnum.CANCELLED,
      ],
    };
  }
  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i");
    filter.$or = [
      { requestNumber: rx },
      { ownerNameSnapshot: rx },
      { pharmacyNameSnapshot: rx },
      { ownerPhoneSnapshot: rx },
      { ownerEmailSnapshot: rx },
      { leadContactName: rx },
      { leadPharmacyName: rx },
      { leadPhone: rx },
      { "items.serviceSnapshot.nameEn": rx },
      { "items.serviceSnapshot.nameAr": rx },
    ];
  }

  const [rows, total, statusCountsAgg] = await Promise.all([
    populateAdminRequestQuery(
      ServiceRequestModel.find(filter).sort(p.sort).skip(p.skip).limit(p.limit),
    ).lean(),
    ServiceRequestModel.countDocuments(filter),
    ServiceRequestModel.aggregate([
      {
        $group: {
          _id: { status: "$status", source: "$source" },
          count: { $sum: 1 },
        },
      },
    ]),
  ]);

  const summary = {
    total: 0,
    publicLeads: 0,
    byStatus: {},
  };
  for (const row of statusCountsAgg) {
    summary.total += row.count;
    if (row._id.source === ServiceRequestSourceEnum.PUBLIC_LEAD) {
      summary.publicLeads += row.count;
    }
    summary.byStatus[row._id.status] =
      (summary.byStatus[row._id.status] ?? 0) + row.count;
  }

  return {
    count: rows.length,
    data: rows,
    summary,
    meta: buildMeta({ ...p, total }),
  };
};

export const adminGetServiceRequestById = async (id) => {
  const doc = await populateAdminRequestQuery(
    ServiceRequestModel.findById(id),
  ).lean();
  if (!doc) throw NotFoundException({ message: "Service request not found" });
  return doc;
};

export const adminListSuperAdmins = async () => {
  return UserModel.find({
    role: RoleEnum.SUPER_ADMIN,
    status: UserStatusEnum.ACTIVE,
  })
    .select("_id fullName email")
    .sort({ fullName: 1 })
    .lean();
};

export const adminUpdateServiceRequest = async (id, input, actor, ip) => {
  const doc = await ServiceRequestModel.findById(id);
  if (!doc) throw NotFoundException({ message: "Service request not found" });

  const prevStatus = doc.status;
  const nextStatus = input.status ?? doc.status;

  if (!canTransitionServiceRequestStatus(prevStatus, nextStatus)) {
    throw BadRequestException({
      message: `Invalid status transition from '${prevStatus}' to '${nextStatus}'`,
    });
  }

  if (
    nextStatus === ServiceRequestStatusEnum.REJECTED &&
    !input.rejectionReason &&
    !doc.rejectionReason
  ) {
    throw BadRequestException({
      message: "Rejection reason is required when rejecting a request",
    });
  }
  if (
    nextStatus === ServiceRequestStatusEnum.CANCELLED &&
    !input.cancellationReason &&
    !doc.cancellationReason
  ) {
    throw BadRequestException({
      message: "Cancellation reason is required when cancelling a request",
    });
  }

  if (input.assignedAdminId !== undefined) {
    if (input.assignedAdminId) {
      const adminExists = await UserModel.exists({
        _id: input.assignedAdminId,
        role: RoleEnum.SUPER_ADMIN,
        status: UserStatusEnum.ACTIVE,
      });
      if (!adminExists) {
        throw BadRequestException({ message: "Assigned Super Admin not found" });
      }
      doc.assignedAdminId = toObjectId(input.assignedAdminId);
    } else {
      doc.assignedAdminId = null;
    }
  }

  const quotationJustShared =
    (input.shareQuotation === true ||
      nextStatus === ServiceRequestStatusEnum.QUOTATION_SENT) &&
    (input.quotedPriceMinor !== undefined || doc.quotedPriceMinor !== null);

  if (input.quotedPriceMinor !== undefined) {
    doc.quotedPriceMinor = input.quotedPriceMinor;
  }
  if (input.quotationNotes !== undefined) {
    doc.quotationNotes = input.quotationNotes;
  }
  if (quotationJustShared) {
    doc.quotationSharedAt = new Date();
  }
  if (input.finalAgreedPriceMinor !== undefined) {
    doc.finalAgreedPriceMinor = input.finalAgreedPriceMinor;
  }
  if (input.expectedCompletionDate !== undefined) {
    doc.expectedCompletionDate = input.expectedCompletionDate
      ? combineDateTime(input.expectedCompletionDate)
      : null;
  }
  if (input.followUpDate !== undefined) {
    doc.followUpDate = input.followUpDate
      ? combineDateTime(input.followUpDate)
      : null;
  }
  if (input.communicationOutcome !== undefined) {
    doc.communicationOutcome = input.communicationOutcome;
  }
  if (input.rejectionReason !== undefined) {
    doc.rejectionReason = input.rejectionReason;
  }
  if (input.cancellationReason !== undefined) {
    doc.cancellationReason = input.cancellationReason;
  }

  const infoRequestedNow = Boolean(input.requestAdditionalInfo);
  if (infoRequestedNow) {
    doc.needsOwnerInfo = true;
    doc.infoRequestMessage =
      input.infoRequestMessage ||
      input.ownerVisibleMessage ||
      "Please provide additional details for your request.";
  }

  doc.status = nextStatus;
  if (nextStatus === ServiceRequestStatusEnum.COMPLETED && !doc.completedAt) {
    doc.completedAt = new Date();
    doc.needsOwnerInfo = false;
  }
  if (nextStatus === ServiceRequestStatusEnum.CANCELLED && !doc.cancelledAt) {
    doc.cancelledAt = new Date();
    doc.cancelledBy = actor._id;
    doc.needsOwnerInfo = false;
  }

  const statusChanged = prevStatus !== nextStatus;
  const ownerMessage =
    input.ownerVisibleMessage ||
    (infoRequestedNow ? doc.infoRequestMessage : "") ||
    (nextStatus === ServiceRequestStatusEnum.REJECTED ? doc.rejectionReason : "") ||
    (nextStatus === ServiceRequestStatusEnum.CANCELLED ? doc.cancellationReason : "");

  if (statusChanged || quotationJustShared || infoRequestedNow || ownerMessage) {
    doc.activities.push({
      action: infoRequestedNow
        ? "additional_info_requested"
        : quotationJustShared
          ? "quotation_shared"
          : statusChanged
            ? "status_updated"
            : "admin_update",
      fromStatus: prevStatus,
      toStatus: nextStatus,
      message:
        ownerMessage ||
        (quotationJustShared
          ? `Quotation shared (${((doc.quotedPriceMinor ?? 0) / 100).toFixed(2)} EGP).`
          : `Status updated from ${prevStatus} to ${nextStatus}.`),
      isInternal: false,
      actorId: actor._id,
      actorName: actor.fullName || "Platform Admin",
      actorRole: RoleEnum.SUPER_ADMIN,
    });
  } else if (input.communicationOutcome) {
    doc.activities.push({
      action: "communication_logged",
      fromStatus: prevStatus,
      toStatus: nextStatus,
      message: input.communicationOutcome,
      isInternal: true,
      actorId: actor._id,
      actorName: actor.fullName || "Platform Admin",
      actorRole: RoleEnum.SUPER_ADMIN,
    });
  }

  await doc.save();

  await logActivity({
    userId: actor._id,
    ownerId: doc.ownerId ?? null,
    action: ActivityActionEnum.SERVICE_REQUEST_UPDATED,
    entityType: "ServiceRequest",
    entityId: doc._id,
    oldValues: { status: prevStatus },
    newValues: {
      requestNumber: doc.requestNumber,
      status: nextStatus,
      quotedPriceMinor: doc.quotedPriceMinor,
      finalAgreedPriceMinor: doc.finalAgreedPriceMinor,
      assignedAdminId: doc.assignedAdminId,
    },
    ip,
  });

  // Notify authenticated Owner (deduplicated per event sequence)
  if (doc.ownerId) {
    const seqNum = doc.activities.length;
    if (infoRequestedNow) {
      await notifyOwner({
        ownerId: doc.ownerId,
        type: NotificationTypeEnum.SERVICE_REQUEST_INFO_REQUESTED,
        title: `Additional Info Needed — ${doc.requestNumber}`,
        titleAr: `مطلوب معلومات إضافية للطلب ${doc.requestNumber}`,
        message: doc.infoRequestMessage,
        messageAr: doc.infoRequestMessage,
        severity: "warning",
        alertKey: `service_req:${String(doc._id)}:info_req:${seqNum}`,
        actionUrl: "/owner/service-requests",
        entityType: "ServiceRequest",
        entityId: doc._id,
      });
    } else if (quotationJustShared) {
      const priceText =
        doc.quotedPriceMinor != null
          ? `${(doc.quotedPriceMinor / 100).toFixed(2)} EGP`
          : "";
      await notifyOwner({
        ownerId: doc.ownerId,
        type: NotificationTypeEnum.SERVICE_REQUEST_QUOTED,
        title: `Quotation Shared — ${doc.requestNumber}`,
        titleAr: `تم إرسال عرض سعر للطلب ${doc.requestNumber}`,
        message: `A quotation${priceText ? ` of ${priceText}` : ""} is ready for your review.`,
        messageAr: `تمت مشاركة عرض سعر${priceText ? ` بقيمة ${priceText}` : ""} لطلب الخدمة الخاص بك.`,
        severity: "info",
        alertKey: `service_req:${String(doc._id)}:quoted:${seqNum}`,
        actionUrl: "/owner/service-requests",
        entityType: "ServiceRequest",
        entityId: doc._id,
      });
    } else if (statusChanged) {
      await notifyOwner({
        ownerId: doc.ownerId,
        type: NotificationTypeEnum.SERVICE_REQUEST_UPDATED,
        title: `Service Request ${doc.requestNumber} Updated`,
        titleAr: `تحديث حالة طلب الخدمة ${doc.requestNumber}`,
        message: `Your service request status is now '${nextStatus}'.${ownerMessage ? ` ${ownerMessage}` : ""}`,
        messageAr: `أصبحت حالة طلب الخدمة الخاص بك الآن (${nextStatus}).${ownerMessage ? ` ${ownerMessage}` : ""}`,
        severity:
          nextStatus === ServiceRequestStatusEnum.REJECTED
            ? "warning"
            : "info",
        alertKey: `service_req:${String(doc._id)}:status:${nextStatus}:${seqNum}`,
        actionUrl: "/owner/service-requests",
        entityType: "ServiceRequest",
        entityId: doc._id,
      });
    }
  }

  return adminGetServiceRequestById(doc._id);
};

export const adminAddInternalNote = async (id, { note }, actor, ip) => {
  const doc = await ServiceRequestModel.findById(id);
  if (!doc) throw NotFoundException({ message: "Service request not found" });

  doc.internalNotes.push({
    note,
    createdBy: actor._id,
    createdByName: actor.fullName || "Super Admin",
    createdAt: new Date(),
  });
  doc.activities.push({
    action: "internal_note_added",
    fromStatus: doc.status,
    toStatus: doc.status,
    message: note,
    isInternal: true,
    actorId: actor._id,
    actorName: actor.fullName || "Super Admin",
    actorRole: RoleEnum.SUPER_ADMIN,
  });
  await doc.save();

  await logActivity({
    userId: actor._id,
    action: ActivityActionEnum.SERVICE_REQUEST_UPDATED,
    entityType: "ServiceRequest",
    entityId: doc._id,
    newValues: { internalNoteAdded: true },
    ip,
  });

  return adminGetServiceRequestById(doc._id);
};

export const adminLinkPublicLeadToOwner = async (
  id,
  { ownerId, branchId },
  actor,
  ip,
) => {
  const doc = await ServiceRequestModel.findById(id);
  if (!doc) throw NotFoundException({ message: "Service request not found" });
  if (doc.source !== ServiceRequestSourceEnum.PUBLIC_LEAD) {
    throw BadRequestException({
      message: "Only public leads can be linked to an owner account",
    });
  }

  const [ownerDoc, tenantSettings, branchDoc] = await Promise.all([
    UserModel.findOne({ _id: ownerId, role: RoleEnum.OWNER })
      .select("fullName email phone")
      .lean(),
    SettingModel.findOne({ scope: "tenant", ownerId })
      .select("displayName businessName businessPhone")
      .lean(),
    branchId
      ? PharmacyModel.findOne({ _id: branchId, ownerId })
          .select("name address")
          .lean()
      : Promise.resolve(null),
  ]);
  if (!ownerDoc) throw NotFoundException({ message: "Owner account not found" });
  if (branchId && !branchDoc) {
    throw BadRequestException({
      message: "Branch does not belong to the selected owner",
    });
  }

  doc.ownerId = ownerDoc._id;
  doc.tenantId = ownerDoc._id;
  doc.ownerNameSnapshot = ownerDoc.fullName || doc.leadContactName;
  doc.pharmacyNameSnapshot =
    tenantSettings?.displayName ||
    tenantSettings?.businessName ||
    doc.leadPharmacyName;
  doc.ownerEmailSnapshot = ownerDoc.email || doc.leadEmail;
  doc.ownerPhoneSnapshot =
    ownerDoc.phone || tenantSettings?.businessPhone || doc.leadPhone;
  if (branchDoc) {
    doc.branchId = branchDoc._id;
    doc.branchNameSnapshot = branchDoc.name;
    doc.branchAddressSnapshot = branchDoc.address || "";
  }
  doc.leadVerifiedAt = new Date();
  doc.leadLinkedBy = actor._id;
  doc.activities.push({
    action: "lead_linked_to_owner",
    fromStatus: doc.status,
    toStatus: doc.status,
    message: `Lead verified and associated with pharmacy owner ${ownerDoc.fullName}.`,
    isInternal: true,
    actorId: actor._id,
    actorName: actor.fullName || "Super Admin",
    actorRole: RoleEnum.SUPER_ADMIN,
  });
  await doc.save();

  await logActivity({
    userId: actor._id,
    ownerId: ownerDoc._id,
    action: ActivityActionEnum.SERVICE_REQUEST_LEAD_LINKED,
    entityType: "ServiceRequest",
    entityId: doc._id,
    newValues: {
      requestNumber: doc.requestNumber,
      linkedOwnerId: String(ownerDoc._id),
    },
    ip,
  });

  return adminGetServiceRequestById(doc._id);
};
