import { z } from "zod";
import {
  PlatformServiceCategoryEnum,
  PlatformServicePlacementEnum,
  PlatformServicePricingModeEnum,
  ServiceRequestSourceEnum,
  ServiceRequestStatusEnum,
} from "../../common/enum/index.js";
import { generalValidationFields as f } from "../../common/validation.js";

const categoryEnum = z.enum(Object.values(PlatformServiceCategoryEnum));
const pricingModeEnum = z.enum(Object.values(PlatformServicePricingModeEnum));
const placementEnum = z.enum(Object.values(PlatformServicePlacementEnum));
const requestStatusEnum = z.enum(Object.values(ServiceRequestStatusEnum));
const requestSourceEnum = z.enum(Object.values(ServiceRequestSourceEnum));

const optionalNullableMinor = z
  .union([
    z.coerce.number().int().min(0),
    z.literal("").transform(() => null),
    z.null(),
  ])
  .optional();

const boolFromForm = z
  .union([
    z.boolean(),
    z.enum(["true", "false"]).transform((v) => v === "true"),
  ])
  .optional();

const placementsFromForm = z
  .union([
    z.array(placementEnum),
    z.string().transform((raw) => {
      const trimmed = raw.trim();
      if (!trimmed) return [];
      try {
        const parsed = JSON.parse(trimmed);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return trimmed
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean);
      }
    }),
  ])
  .pipe(z.array(placementEnum).max(10))
  .optional();

const itemsFromForm = z
  .union([
    z.array(
      z.strictObject({
        serviceId: z.string().regex(/^[0-9a-fA-F]{24}$/),
        quantity: z.coerce.number().int().min(1).max(10000).optional().default(1),
        notes: z.string().trim().max(500).optional(),
      }),
    ),
    z.string().transform((raw) => {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    }),
  ])
  .pipe(
    z
      .array(
        z.strictObject({
          serviceId: z.string().regex(/^[0-9a-fA-F]{24}$/),
          quantity: z.coerce
            .number()
            .int()
            .min(1)
            .max(10000)
            .optional()
            .default(1),
          notes: z.string().trim().max(500).optional(),
        }),
      )
      .min(1, "Select at least one service")
      .max(20),
  );

export const adminCreateServiceSchema = () =>
  z.object({
    body: z.strictObject({
      nameEn: z.string().trim().min(2).max(160),
      nameAr: z.string().trim().min(2).max(160),
      shortDescriptionEn: z.string().trim().min(3).max(400),
      shortDescriptionAr: z.string().trim().min(3).max(400),
      detailedDescriptionEn: z.string().trim().max(4000).optional(),
      detailedDescriptionAr: z.string().trim().max(4000).optional(),
      category: categoryEnum,
      pricingMode: pricingModeEnum,
      priceMinor: optionalNullableMinor,
      minPriceMinor: optionalNullableMinor,
      maxPriceMinor: optionalNullableMinor,
      currency: z.string().trim().min(3).max(10).optional(),
      estimatedDeliveryEn: z.string().trim().max(160).optional(),
      estimatedDeliveryAr: z.string().trim().max(160).optional(),
      requirementsEn: z.string().trim().max(2000).optional(),
      requirementsAr: z.string().trim().max(2000).optional(),
      contactDeliveryInfoEn: z.string().trim().max(1000).optional(),
      contactDeliveryInfoAr: z.string().trim().max(1000).optional(),
      isActive: boolFromForm,
      isPublished: boolFromForm,
      displayPlacements: placementsFromForm,
      allowQuantity: boolFromForm,
      isFeatured: boolFromForm,
      sortOrder: z.coerce.number().int().min(-1000).max(10000).optional(),
    }),
    headers: f.header(),
  });

export const adminUpdateServiceSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      nameEn: z.string().trim().min(2).max(160).optional(),
      nameAr: z.string().trim().min(2).max(160).optional(),
      shortDescriptionEn: z.string().trim().min(3).max(400).optional(),
      shortDescriptionAr: z.string().trim().min(3).max(400).optional(),
      detailedDescriptionEn: z.string().trim().max(4000).optional(),
      detailedDescriptionAr: z.string().trim().max(4000).optional(),
      category: categoryEnum.optional(),
      pricingMode: pricingModeEnum.optional(),
      priceMinor: optionalNullableMinor,
      minPriceMinor: optionalNullableMinor,
      maxPriceMinor: optionalNullableMinor,
      currency: z.string().trim().min(3).max(10).optional(),
      estimatedDeliveryEn: z.string().trim().max(160).optional(),
      estimatedDeliveryAr: z.string().trim().max(160).optional(),
      requirementsEn: z.string().trim().max(2000).optional(),
      requirementsAr: z.string().trim().max(2000).optional(),
      contactDeliveryInfoEn: z.string().trim().max(1000).optional(),
      contactDeliveryInfoAr: z.string().trim().max(1000).optional(),
      isActive: boolFromForm,
      isPublished: boolFromForm,
      isArchived: boolFromForm,
      removeImage: boolFromForm,
      displayPlacements: placementsFromForm,
      allowQuantity: boolFromForm,
      isFeatured: boolFromForm,
      sortOrder: z.coerce.number().int().min(-1000).max(10000).optional(),
    }),
    headers: f.header(),
  });

export const listServicesSchema = () =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      category: categoryEnum.optional(),
      placement: placementEnum.optional(),
      isActive: z.enum(["true", "false"]).optional(),
      isPublished: z.enum(["true", "false"]).optional(),
      includeArchived: z.enum(["true", "false"]).optional(),
    }),
    headers: f.header(),
  });

export const createOwnerServiceRequestSchema = (lang) =>
  z.object({
    body: z.strictObject({
      items: itemsFromForm,
      branchId: z
        .union([f.mongoId(lang), z.literal("").transform(() => undefined)])
        .optional(),
      address: z.string().trim().max(400).optional(),
      alternativePhone: z.string().trim().max(40).optional(),
      preferredContactTime: z.string().trim().max(140).optional(),
      additionalDetails: z.string().trim().max(3000).optional(),
      idempotencyKey: z.string().trim().min(4).max(120).optional(),
    }),
    headers: f.header(),
  });

export const createPublicServiceLeadSchema = () =>
  z.object({
    body: z.strictObject({
      items: itemsFromForm,
      contactName: z.string().trim().min(2).max(140),
      phone: z.string().trim().min(6).max(40),
      email: z
        .string()
        .trim()
        .max(140)
        .refine(
          (v) => v === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
          "Invalid email address",
        )
        .optional(),
      pharmacyName: z.string().trim().min(2).max(160),
      location: z.string().trim().min(2).max(300),
      preferredContactTime: z.string().trim().max(140).optional(),
      additionalDetails: z.string().trim().max(2000).optional(),
      // Anti-spam honeypot field — must stay empty for real visitors
      website: z.string().max(200).optional(),
    }),
    headers: f.header(),
  });

export const listServiceRequestsSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      status: requestStatusEnum.optional(),
      source: requestSourceEnum.optional(),
      category: categoryEnum.optional(),
      assignedAdminId: f.optionalId(lang),
      ownerId: f.optionalId(lang),
      needsFollowUp: z.enum(["true", "false"]).optional(),
    }),
    headers: f.header(),
  });

export const adminUpdateServiceRequestSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      status: requestStatusEnum.optional(),
      assignedAdminId: z
        .union([f.mongoId(lang), z.literal("").transform(() => null), z.null()])
        .optional(),
      quotedPriceMinor: optionalNullableMinor,
      quotationNotes: z.string().trim().max(2000).optional(),
      shareQuotation: z.boolean().optional(),
      finalAgreedPriceMinor: optionalNullableMinor,
      expectedCompletionDate: z
        .union([f.optionalDate(lang), z.literal("").transform(() => null), z.null()])
        .optional(),
      followUpDate: z
        .union([f.optionalDate(lang), z.literal("").transform(() => null), z.null()])
        .optional(),
      communicationOutcome: z.string().trim().max(1500).optional(),
      ownerVisibleMessage: z.string().trim().max(2000).optional(),
      requestAdditionalInfo: z.boolean().optional(),
      infoRequestMessage: z.string().trim().max(1500).optional(),
      rejectionReason: z.string().trim().max(1000).optional(),
      cancellationReason: z.string().trim().max(1000).optional(),
    }),
    headers: f.header(),
  });

export const adminInternalNoteSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      note: z.string().trim().min(2).max(2000),
    }),
    headers: f.header(),
  });

export const adminLinkLeadSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      ownerId: f.mongoId(lang),
      branchId: f.optionalId(lang),
    }),
    headers: f.header(),
  });

export const ownerCancelServiceRequestSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      reason: z.string().trim().min(3).max(1000),
    }),
    headers: f.header(),
  });

export const ownerAdditionalInfoSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      message: z.string().trim().min(2).max(2000),
    }),
    headers: f.header(),
  });
