import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import {
  SubscriptionPlanStatusEnum,
  SubscriptionStatusEnum,
} from "../../common/enum/index.js";

const featuresObj = z
  .strictObject({
    ocr: z.boolean().optional(),
    whatsapp: z.boolean().optional(),
    multiBranchAnalytics: z.boolean().optional(),
    inventoryForecasting: z.boolean().optional(),
    aiPrescriptionScanner: z.boolean().optional(),
    medicineProfitabilityAnalytics: z.boolean().optional(),
    aiPharmacyAssistant: z.boolean().optional(),
  })
  .optional();

export const createPlanSchema = (lang) =>
  z.object({
    body: z.strictObject({
      name: f.name(lang),
      code: z.string().trim().min(2).max(40),
      description: f.optionalText(500),
      priceMinor: f.minor(lang, { min: 0, name: "Plan price" }),
      currency: z.string().trim().min(3).max(10).optional(),
      durationDays: f.positiveInt(lang, { max: 3650, name: "Duration days" }),
      maxBranches: f.positiveInt(lang, { max: 500, name: "Max branches" }),
      maxStaff: f.positiveInt(lang, { max: 5000, name: "Max staff" }),
      monthlyOcrQuota: f.nonNegInt(lang, { max: 100000, name: "OCR quota" }).optional(),
      monthlyPrescriptionAiQuota: f
        .nonNegInt(lang, { max: 100000, name: "Prescription AI quota" })
        .optional(),
      monthlyWhatsappQuota: f
        .nonNegInt(lang, { max: 100000, name: "WhatsApp quota" })
        .optional(),
      features: featuresObj,
    }),
    headers: f.header(),
  });

export const updatePlanSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      name: f.name(lang).optional(),
      description: f.optionalText(500),
      priceMinor: f.optionalMinor(lang, { min: 0, name: "Plan price" }),
      durationDays: f.positiveInt(lang, { max: 3650, name: "Duration days" }).optional(),
      maxBranches: f.positiveInt(lang, { max: 500, name: "Max branches" }).optional(),
      maxStaff: f.positiveInt(lang, { max: 5000, name: "Max staff" }).optional(),
      monthlyOcrQuota: f.nonNegInt(lang, { max: 100000 }).optional(),
      monthlyPrescriptionAiQuota: f.nonNegInt(lang, { max: 100000 }).optional(),
      monthlyWhatsappQuota: f.nonNegInt(lang, { max: 100000 }).optional(),
      features: featuresObj,
      status: z.enum(Object.values(SubscriptionPlanStatusEnum)).optional(),
    }),
    headers: f.header(),
  });

export const syncPlanFeaturesSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      confirm: z.literal(true),
      reason: f.optionalText(500),
    }),
    headers: f.header(),
  });

export const listSubscriptionsSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      status: z.enum(Object.values(SubscriptionStatusEnum)).optional(),
      ownerId: f.optionalId(lang),
    }),
    headers: f.header(),
  });

export const createSubscriptionSchema = (lang) =>
  z.object({
    body: z.strictObject({
      ownerId: f.mongoId(lang),
      planId: f.mongoId(lang),
      startsAt: f.optionalDate(lang),
      amountMinor: f.minor(lang, { min: 1, name: "Cash collected amount" }),
      collectedAt: f.optionalDate(lang),
      paymentMethod: f.cashPaymentMethod(lang),
      referenceNote: f.optionalText(500),
    }),
    headers: f.header(),
  });

export const renewSubscriptionSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      planId: f.optionalId(lang),
      durationDays: f.positiveInt(lang, { max: 3650 }).optional(),
      amountMinor: f.minor(lang, { min: 1, name: "Cash collected amount" }),
      collectedAt: f.optionalDate(lang),
      paymentMethod: f.cashPaymentMethod(lang),
      referenceNote: f.optionalText(500),
    }),
    headers: f.header(),
  });

export const subscriptionStatusSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      status: z.enum([
        SubscriptionStatusEnum.ACTIVE,
        SubscriptionStatusEnum.SUSPENDED,
      ]),
      reason: f.optionalText(500),
    }),
    headers: f.header(),
  });

export const listCashCollectionsSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      ownerId: f.optionalId(lang),
      recordedBy: f.optionalId(lang),
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
    }),
    headers: f.header(),
  });
