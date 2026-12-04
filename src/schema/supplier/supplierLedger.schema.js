import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import {
  PaymentMethodEnum,
  SupplierLedgerTypeEnum,
} from "../../common/enum/index.js";

export const supplierFinancialSummarySchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    query: z.strictObject({
      branchId: f.optionalId(lang),
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
    }),
    headers: f.header(),
  });

export const supplierLedgerSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      type: z.enum(Object.values(SupplierLedgerTypeEnum)).optional(),
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
    }),
    headers: f.header(),
  });

export const recordSupplierPaymentSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      amountMinor: z.coerce.number().int().min(1).max(1_000_000_000),
      paymentMethod: z
        .enum(Object.values(PaymentMethodEnum))
        .default(PaymentMethodEnum.CASH),
      referenceNumber: f.optionalText(100),
      paidFromDrawer: z
        .union([z.boolean(), z.enum(["true", "false"])])
        .transform((v) => v === true || v === "true")
        .optional()
        .default(false),
      branchId: f.optionalId(lang),
      paidAt: f.optionalDate(lang),
      notes: f.optionalText(1000),
      idempotencyKey: f.optionalText(64),
    }),
    headers: f.header(),
  });

export const reverseSupplierPaymentSchema = (lang) =>
  z.object({
    params: z.strictObject({
      id: f.mongoId(lang),
      paymentId: f.mongoId(lang),
    }),
    body: z.strictObject({
      reason: z
        .string()
        .trim()
        .min(3, "Reversal reason must be at least 3 characters")
        .max(500),
    }),
    headers: f.header(),
  });

export const supplierStatementPdfSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    query: z.strictObject({
      branchId: f.optionalId(lang),
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
      lang: z.enum(["ar", "en"]).optional().default("ar"),
    }),
    headers: f.header(),
  });
