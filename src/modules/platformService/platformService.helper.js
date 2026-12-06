import {
  PlatformServicePricingModeEnum,
  ServiceRequestStatusEnum,
} from "../../common/enum/index.js";
import { BadRequestException } from "../../common/exceptions/index.js";

export const ALLOWED_SERVICE_REQUEST_TRANSITIONS = {
  [ServiceRequestStatusEnum.NEW_REQUEST]: [
    ServiceRequestStatusEnum.UNDER_REVIEW,
    ServiceRequestStatusEnum.CONTACTED,
    ServiceRequestStatusEnum.QUOTATION_SENT,
    ServiceRequestStatusEnum.APPROVED,
    ServiceRequestStatusEnum.IN_PROGRESS,
    ServiceRequestStatusEnum.ON_HOLD,
    ServiceRequestStatusEnum.REJECTED,
    ServiceRequestStatusEnum.CANCELLED,
  ],
  [ServiceRequestStatusEnum.UNDER_REVIEW]: [
    ServiceRequestStatusEnum.CONTACTED,
    ServiceRequestStatusEnum.QUOTATION_SENT,
    ServiceRequestStatusEnum.APPROVED,
    ServiceRequestStatusEnum.IN_PROGRESS,
    ServiceRequestStatusEnum.ON_HOLD,
    ServiceRequestStatusEnum.REJECTED,
    ServiceRequestStatusEnum.CANCELLED,
  ],
  [ServiceRequestStatusEnum.CONTACTED]: [
    ServiceRequestStatusEnum.UNDER_REVIEW,
    ServiceRequestStatusEnum.QUOTATION_SENT,
    ServiceRequestStatusEnum.APPROVED,
    ServiceRequestStatusEnum.IN_PROGRESS,
    ServiceRequestStatusEnum.ON_HOLD,
    ServiceRequestStatusEnum.REJECTED,
    ServiceRequestStatusEnum.CANCELLED,
  ],
  [ServiceRequestStatusEnum.QUOTATION_SENT]: [
    ServiceRequestStatusEnum.CONTACTED,
    ServiceRequestStatusEnum.APPROVED,
    ServiceRequestStatusEnum.IN_PROGRESS,
    ServiceRequestStatusEnum.ON_HOLD,
    ServiceRequestStatusEnum.REJECTED,
    ServiceRequestStatusEnum.CANCELLED,
  ],
  [ServiceRequestStatusEnum.APPROVED]: [
    ServiceRequestStatusEnum.IN_PROGRESS,
    ServiceRequestStatusEnum.ON_HOLD,
    ServiceRequestStatusEnum.COMPLETED,
    ServiceRequestStatusEnum.CANCELLED,
    ServiceRequestStatusEnum.REJECTED,
  ],
  [ServiceRequestStatusEnum.IN_PROGRESS]: [
    ServiceRequestStatusEnum.ON_HOLD,
    ServiceRequestStatusEnum.COMPLETED,
    ServiceRequestStatusEnum.CANCELLED,
  ],
  [ServiceRequestStatusEnum.ON_HOLD]: [
    ServiceRequestStatusEnum.UNDER_REVIEW,
    ServiceRequestStatusEnum.CONTACTED,
    ServiceRequestStatusEnum.QUOTATION_SENT,
    ServiceRequestStatusEnum.APPROVED,
    ServiceRequestStatusEnum.IN_PROGRESS,
    ServiceRequestStatusEnum.REJECTED,
    ServiceRequestStatusEnum.CANCELLED,
  ],
  [ServiceRequestStatusEnum.COMPLETED]: [],
  [ServiceRequestStatusEnum.REJECTED]: [],
  [ServiceRequestStatusEnum.CANCELLED]: [],
};

export const OWNER_CANCELLABLE_SERVICE_STATUSES = new Set([
  ServiceRequestStatusEnum.NEW_REQUEST,
  ServiceRequestStatusEnum.UNDER_REVIEW,
  ServiceRequestStatusEnum.CONTACTED,
  ServiceRequestStatusEnum.QUOTATION_SENT,
  ServiceRequestStatusEnum.ON_HOLD,
]);

export const canTransitionServiceRequestStatus = (fromStatus, toStatus) => {
  if (!toStatus || fromStatus === toStatus) return true;
  const allowed = ALLOWED_SERVICE_REQUEST_TRANSITIONS[fromStatus] ?? [];
  return allowed.includes(toStatus);
};

export const validateServicePricing = ({
  pricingMode,
  priceMinor = null,
  minPriceMinor = null,
  maxPriceMinor = null,
}) => {
  if (
    pricingMode === PlatformServicePricingModeEnum.FIXED ||
    pricingMode === PlatformServicePricingModeEnum.STARTING_FROM
  ) {
    if (priceMinor === null || priceMinor === undefined || priceMinor < 0) {
      throw BadRequestException({
        message: `priceMinor is required for pricing mode '${pricingMode}'`,
      });
    }
    return {
      priceMinor: Number(priceMinor),
      minPriceMinor: null,
      maxPriceMinor: null,
    };
  }

  if (pricingMode === PlatformServicePricingModeEnum.PRICE_RANGE) {
    if (
      minPriceMinor === null ||
      minPriceMinor === undefined ||
      maxPriceMinor === null ||
      maxPriceMinor === undefined
    ) {
      throw BadRequestException({
        message: "Both minPriceMinor and maxPriceMinor are required for price_range",
      });
    }
    if (Number(maxPriceMinor) < Number(minPriceMinor)) {
      throw BadRequestException({
        message: "maxPriceMinor must be greater than or equal to minPriceMinor",
      });
    }
    return {
      priceMinor: null,
      minPriceMinor: Number(minPriceMinor),
      maxPriceMinor: Number(maxPriceMinor),
    };
  }

  // custom_quotation or free
  return {
    priceMinor: pricingMode === PlatformServicePricingModeEnum.FREE ? 0 : null,
    minPriceMinor: null,
    maxPriceMinor: null,
  };
};

export const slugifyServiceName = (nameEn) => {
  const base = String(nameEn ?? "service")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return base || "platform-service";
};

export const buildServiceSnapshot = (service) => ({
  nameEn: service.nameEn,
  nameAr: service.nameAr,
  shortDescriptionEn: service.shortDescriptionEn || "",
  shortDescriptionAr: service.shortDescriptionAr || "",
  category: service.category,
  pricingMode: service.pricingMode,
  priceMinor: service.priceMinor ?? null,
  minPriceMinor: service.minPriceMinor ?? null,
  maxPriceMinor: service.maxPriceMinor ?? null,
  currency: service.currency || "EGP",
  estimatedDeliveryEn: service.estimatedDeliveryEn || "",
  estimatedDeliveryAr: service.estimatedDeliveryAr || "",
});

/**
 * Strictly public service DTO for unauthenticated login page & owner catalog display.
 * Never leaks admin metadata, internal flags, or tenant data.
 */
export const serializePublicService = (svc) => ({
  _id: String(svc._id),
  slug: svc.slug,
  nameEn: svc.nameEn,
  nameAr: svc.nameAr,
  shortDescriptionEn: svc.shortDescriptionEn,
  shortDescriptionAr: svc.shortDescriptionAr,
  detailedDescriptionEn: svc.detailedDescriptionEn || "",
  detailedDescriptionAr: svc.detailedDescriptionAr || "",
  category: svc.category,
  pricingMode: svc.pricingMode,
  priceMinor: svc.priceMinor ?? null,
  minPriceMinor: svc.minPriceMinor ?? null,
  maxPriceMinor: svc.maxPriceMinor ?? null,
  currency: svc.currency || "EGP",
  estimatedDeliveryEn: svc.estimatedDeliveryEn || "",
  estimatedDeliveryAr: svc.estimatedDeliveryAr || "",
  requirementsEn: svc.requirementsEn || "",
  requirementsAr: svc.requirementsAr || "",
  contactDeliveryInfoEn: svc.contactDeliveryInfoEn || "",
  contactDeliveryInfoAr: svc.contactDeliveryInfoAr || "",
  imageFileId: svc.imageFileId ? String(svc.imageFileId) : null,
  displayPlacements: svc.displayPlacements ?? [],
  allowQuantity: svc.allowQuantity !== false,
  isFeatured: Boolean(svc.isFeatured),
  sortOrder: svc.sortOrder ?? 0,
});

/**
 * Owner-safe request serializer:
 * - Strictly strips `internalNotes`, `communicationOutcome`, `followUpDate`, `assignedAdminId`,
 *   and all `activities` entries with `isInternal === true`.
 * - Shares quotation ONLY when `quotationSharedAt` is set (or status >= quotation_sent).
 */
export const serializeServiceRequestForOwner = (doc) => {
  if (!doc) return null;
  const plain = doc.toObject ? doc.toObject() : doc;
  const canSeeQuote = Boolean(plain.quotationSharedAt);

  return {
    _id: String(plain._id),
    requestNumber: plain.requestNumber,
    source: plain.source,
    ownerNameSnapshot: plain.ownerNameSnapshot || "",
    pharmacyNameSnapshot: plain.pharmacyNameSnapshot || "",
    branchId: plain.branchId ? String(plain.branchId?._id ?? plain.branchId) : null,
    branchNameSnapshot: plain.branchNameSnapshot || "",
    branchAddressSnapshot: plain.branchAddressSnapshot || "",
    items: (plain.items ?? []).map((it) => ({
      _id: it._id ? String(it._id) : undefined,
      serviceId: String(it.serviceId?._id ?? it.serviceId),
      quantity: it.quantity ?? 1,
      notes: it.notes || "",
      serviceSnapshot: it.serviceSnapshot,
    })),
    address: plain.address || "",
    alternativePhone: plain.alternativePhone || "",
    preferredContactTime: plain.preferredContactTime || "",
    additionalDetails: plain.additionalDetails || "",
    attachmentFileIds: (plain.attachmentFileIds ?? []).map((id) =>
      String(id?._id ?? id),
    ),
    status: plain.status,
    canCancel: OWNER_CANCELLABLE_SERVICE_STATUSES.has(plain.status),
    quotedPriceMinor: canSeeQuote ? (plain.quotedPriceMinor ?? null) : null,
    quotationNotes: canSeeQuote ? (plain.quotationNotes || "") : "",
    quotationSharedAt: plain.quotationSharedAt ?? null,
    finalAgreedPriceMinor: canSeeQuote
      ? (plain.finalAgreedPriceMinor ?? null)
      : null,
    expectedCompletionDate: plain.expectedCompletionDate ?? null,
    needsOwnerInfo: Boolean(plain.needsOwnerInfo),
    infoRequestMessage: plain.needsOwnerInfo ? (plain.infoRequestMessage || "") : "",
    rejectionReason: plain.rejectionReason || "",
    cancellationReason: plain.cancellationReason || "",
    completedAt: plain.completedAt ?? null,
    cancelledAt: plain.cancelledAt ?? null,
    activities: (plain.activities ?? [])
      .filter((a) => !a.isInternal)
      .map((a) => ({
        _id: a._id ? String(a._id) : undefined,
        action: a.action,
        fromStatus: a.fromStatus ?? null,
        toStatus: a.toStatus ?? null,
        message: a.message || "",
        actorName: a.actorName || "",
        actorRole: a.actorRole ?? null,
        attachmentFileIds: (a.attachmentFileIds ?? []).map((id) =>
          String(id?._id ?? id),
        ),
        createdAt: a.createdAt,
      })),
    createdAt: plain.createdAt,
    updatedAt: plain.updatedAt,
  };
};
