import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import { PurchaseReturnStatusEnum } from "../../common/enum/index.js";

export const verifyPurchaseReturnSchema = (lang) =>
  z.object({
    body: z.strictObject({
      invoiceNumber: z.string().trim().min(2).max(60),
      supplierId: f.optionalId(lang),
    }),
    headers: f.header(),
  });

export const listPurchaseReturnsSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      supplierId: f.optionalId(lang),
      status: z.enum(Object.values(PurchaseReturnStatusEnum)).optional(),
    }),
    headers: f.header(),
  });

export const createPurchaseReturnSchema = (lang) =>
  z.object({
    body: z.strictObject({
      purchaseInvoiceId: f.mongoId(lang),
      items: z
        .array(
          z.strictObject({
            purchaseInvoiceItemId: f.mongoId(lang),
            quantity: f.positiveInt(lang, { max: 1_000_000 }),
          }),
        )
        .min(1, "Select at least one item to return to supplier")
        .max(200),
      reason: z.string().trim().min(3, "Return reason is required").max(1000),
      idempotencyKey: f.optionalText(64),
    }),
    headers: f.header(),
  });

export const purchaseReturnIdSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    headers: f.header(),
  });

export const rejectPurchaseReturnSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      reason: z.string().trim().min(3, "Rejection reason is required").max(1000),
    }),
    headers: f.header(),
  });
