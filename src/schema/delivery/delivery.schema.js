import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import {
  DeliveryCollectionStatusEnum,
  DeliveryPersonTypeEnum,
  DeliveryStatusEnum,
  PaymentMethodEnum,
  SaleUnitEnum,
} from "../../common/enum/index.js";

const deliveryTypes = Object.values(DeliveryPersonTypeEnum);
const deliveryStatuses = Object.values(DeliveryStatusEnum);
const collectionStatuses = Object.values(DeliveryCollectionStatusEnum);
const paymentMethods = Object.values(PaymentMethodEnum);

export const listDeliveryPersonnelSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      type: z.enum(deliveryTypes).optional(),
      branchId: f.optionalId(lang),
      isActive: z
        .enum(["true", "false"])
        .transform((v) => v === "true")
        .optional(),
    }),
    headers: f.header(),
  });

export const assignableDeliveryPersonnelSchema = (lang) =>
  z.object({
    query: z.strictObject({
      branchId: f.optionalId(lang),
      search: f.optionalText(100),
    }),
    headers: f.header(),
  });

export const createDeliveryPersonSchema = (lang) =>
  z.object({
    body: z.strictObject({
      type: z.enum(deliveryTypes),
      employeeId: f.optionalId(lang),
      branchIds: z.array(f.mongoId(lang)).max(50).optional().default([]),
      fullName: z.string().trim().min(2).max(120).optional(),
      phone: f.optionalPhone(lang),
      secondaryPhone: f.optionalPhone(lang),
      vehicleType: f.optionalText(60),
      plateNumber: f.optionalText(40),
      companyName: f.optionalText(140),
      companyContactName: f.optionalText(120),
      companyContactPhone: f.optionalPhone(lang),
      nationalId: f.optionalText(30),
      notes: f.optionalText(1000),
      isActive: z.boolean().optional().default(true),
    }),
    headers: f.header(),
  });

export const updateDeliveryPersonSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      type: z.enum(deliveryTypes).optional(),
      branchIds: z.array(f.mongoId(lang)).max(50).optional(),
      fullName: z.string().trim().min(2).max(120).optional(),
      phone: f.optionalPhone(lang),
      secondaryPhone: f.optionalPhone(lang),
      vehicleType: f.optionalText(60),
      plateNumber: f.optionalText(40),
      companyName: f.optionalText(140),
      companyContactName: f.optionalText(120),
      companyContactPhone: f.optionalPhone(lang),
      nationalId: f.optionalText(30),
      notes: f.optionalText(1000),
      isActive: z.boolean().optional(),
    }),
    headers: f.header(),
  });

export const toggleDeliveryPersonStatusSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      isActive: z.boolean(),
    }),
    headers: f.header(),
  });

export const listPendingDeliveriesSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      deliveryStatus: z.enum(deliveryStatuses).optional(),
      collectionStatus: z.enum(collectionStatuses).optional(),
      deliveryAssigneeId: f.optionalId(lang),
      includeSettled: z
        .enum(["true", "false"])
        .transform((v) => v === "true")
        .optional(),
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
    }),
    headers: f.header(),
  });

export const dispatchDeliverySchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z
      .strictObject({
        deliveryAssigneeId: f.optionalId(lang),
        note: f.optionalText(500),
      })
      .optional()
      .default({}),
    headers: f.header(),
  });

export const updateDeliveryStatusSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      deliveryStatus: z.enum([
        DeliveryStatusEnum.PREPARING,
        DeliveryStatusEnum.OUT_FOR_DELIVERY,
        DeliveryStatusEnum.DELIVERED,
        DeliveryStatusEnum.FAILED,
        DeliveryStatusEnum.DELIVERED_AWAITING_COLLECTION,
        DeliveryStatusEnum.RETURNED_AWAITING_RECONCILIATION,
      ]),
      deliveryAssigneeId: f.optionalId(lang),
      note: f.optionalText(500),
    }),
    headers: f.header(),
  });

export const reconcileDeliveryCollectionSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      collectedAmountMinor: z.coerce.number().int().min(0).max(1_000_000_000),
      paymentMethod: z.enum(paymentMethods).default(PaymentMethodEnum.CASH),
      collectedAt: z
        .string()
        .trim()
        .refine((v) => !v || !Number.isNaN(Date.parse(v)), "Invalid collection date/time")
        .optional(),
      referenceNumber: f.optionalText(100),
      shortfallResolution: z
        .enum(["keep_pending", "customer_unpaid", "rider_shortage", ""])
        .transform((v) => (v === "" ? null : v))
        .nullable()
        .optional(),
      shortfallAttribution: z
        .enum(["customer_unpaid", "rider_shortage", ""])
        .transform((v) => (v === "" ? null : v))
        .nullable()
        .optional(),
      discrepancyReason: f.optionalText(1000),
      ownerApproverEmail: f.optionalText(160),
      ownerApproverPassword: z.string().max(128).optional(),
      ownerApprover: z
        .strictObject({
          email: f.email(lang),
          password: z.string().min(1).max(128),
        })
        .optional(),
      notes: f.optionalText(1000),
      idempotencyKey: f.optionalText(64),
    }),
    headers: f.header(),
  });

export const reverseDeliveryCollectionSchema = (lang) =>
  z.object({
    params: z.strictObject({
      id: f.mongoId(lang),
      collectionId: f.mongoId(lang),
    }),
    body: z.strictObject({
      reason: z
        .string()
        .trim()
        .min(3, "Reversal reason must be at least 3 characters")
        .max(1000),
      idempotencyKey: f.optionalText(64),
    }),
    headers: f.header(),
  });

export const failOrReturnDeliverySchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      outcome: z
        .enum([DeliveryStatusEnum.FAILED, DeliveryStatusEnum.RETURNED])
        .default(DeliveryStatusEnum.FAILED),
      reason: z
        .string()
        .trim()
        .min(3, "Failure or return reason must be at least 3 characters")
        .max(1000),
      items: z
        .array(
          z.strictObject({
            salesInvoiceItemId: f.mongoId(lang),
            quantity: f.positiveInt(lang, { max: 10000 }),
            returnUnit: z.enum(Object.values(SaleUnitEnum)).optional(),
            returnUnitQuantity: f.positiveInt(lang, { max: 10000 }).optional(),
          }),
        )
        .min(1)
        .max(200)
        .optional(),
      refundPaymentMethod: z.enum(paymentMethods).optional(),
      refundToCustomerCreditMinor: f
        .minor(lang, { min: 0, name: "Customer credit refund" })
        .optional(),
      idempotencyKey: f.optionalText(64),
    }),
    headers: f.header(),
  });

export const cancelDeliverySchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      status: z
        .enum([DeliveryStatusEnum.CANCELLED, DeliveryStatusEnum.FAILED])
        .default(DeliveryStatusEnum.FAILED),
      reason: z
        .string()
        .trim()
        .min(3, "Cancellation/failure reason must be at least 3 characters")
        .max(1000),
    }),
    headers: f.header(),
  });
