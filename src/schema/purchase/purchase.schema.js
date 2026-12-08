import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import {
  DiscountTypeEnum,
  PurchaseSourceEnum,
  PurchaseStatusEnum,
} from "../../common/enum/index.js";
import { validateScannerItemPricing } from "../../modules/accounting/costing.calc.js";

const purchaseItemSchema = (lang) =>
  z
    .strictObject({
      medicineId: f.mongoId(lang),
      quantity: f.positiveInt(lang, { max: 1_000_000 }),
      bonusQuantity: f.nonNegInt(lang, { max: 1_000_000 }).default(0),
      unitPurchasePriceMinor: f
        .minor(lang, { min: 0, name: "Unit purchase price" })
        .optional(),
      discountType: z
        .enum(Object.values(DiscountTypeEnum))
        .default(DiscountTypeEnum.PERCENT),
      discountValue: f.nonNegInt(lang, { max: 100_000_000 }).default(0),
      sellingPriceMinor: f.optionalMinor(lang, { min: 0, name: "Selling price" }),
      pharmacistDiscountMinor: f.optionalMinor(lang, {
        min: 0,
        name: "Pharmacist discount",
      }),
      pharmacistDiscountType: z
        .enum(Object.values(DiscountTypeEnum))
        .optional(),
      pharmacistDiscountPctBps: f
        .nonNegInt(lang, { max: 10000, name: "Discount percentage" })
        .optional(),
      pricingSource: z.enum(["barcode_scan", "manual", "ocr"]).optional(),
      scannedBarcode: f.optionalText(64),
      batchNumber: z.string().trim().min(1).max(80),
      expiryDate: f.date(lang),
    })
    .superRefine((item, ctx) => {
      const isScannerPriced =
        item.pricingSource === "barcode_scan" ||
        item.pharmacistDiscountMinor !== undefined ||
        item.pharmacistDiscountPctBps !== undefined;

      if (!isScannerPriced) {
        if (item.unitPurchasePriceMinor === undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["unitPurchasePriceMinor"],
            message: "Unit purchase price is required",
          });
        }
        return;
      }

      try {
        validateScannerItemPricing({
          sellingPriceMinor: item.sellingPriceMinor,
          unitPurchasePriceMinor: item.unitPurchasePriceMinor,
          pharmacistDiscountMinor: item.pharmacistDiscountMinor,
          pharmacistDiscountType: item.pharmacistDiscountType,
          pharmacistDiscountPctBps: item.pharmacistDiscountPctBps,
        });
      } catch (err) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["unitPurchasePriceMinor"],
          message: err?.message || "Invalid scanner pricing",
        });
      }
    });

export const listPurchasesSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      supplierId: f.optionalId(lang),
      status: z.enum(Object.values(PurchaseStatusEnum)).optional(),
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
    }),
    headers: f.header(),
  });

export const purchaseIdSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    headers: f.header(),
  });

export const createPurchaseSchema = (lang) =>
  z.object({
    body: z.strictObject({
      branchId: f.mongoId(lang),
      supplierId: f.mongoId(lang),
      supplierInvoiceNumber: f.optionalText(100),
      invoiceDate: f.date(lang),
      source: z
        .enum(Object.values(PurchaseSourceEnum))
        .default(PurchaseSourceEnum.MANUAL),
      ocrJobId: f.optionalId(lang),
      invoiceFileId: f.optionalId(lang),
      statedTotalMinor: f.optionalMinor(lang, { min: 0 }),
      submitForReview: z.boolean().optional(),
      notes: f.optionalText(2000),
      idempotencyKey: f.optionalText(64),
      items: z.array(purchaseItemSchema(lang)).min(1, "At least one item is required").max(500),
    }),
    headers: f.header(),
  });

export const updatePurchaseSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      supplierId: f.optionalId(lang),
      supplierInvoiceNumber: f.optionalText(100),
      invoiceDate: f.optionalDate(lang),
      statedTotalMinor: f.optionalMinor(lang, { min: 0 }),
      notes: f.optionalText(2000),
      items: z.array(purchaseItemSchema(lang)).min(1).max(500).optional(),
    }),
    headers: f.header(),
  });

export const approvePurchaseSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      idempotencyKey: f.optionalText(64),
    }),
    headers: f.header(),
  });

export const rejectPurchaseSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      reason: z.string().trim().min(3, "Rejection reason is required").max(1000),
    }),
    headers: f.header(),
  });

export const cancelPurchaseSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      reason: z.string().trim().min(3, "Cancellation reason is required").max(1000),
    }),
    headers: f.header(),
  });

export const createOcrJobSchema = (lang) =>
  z.object({
    body: z.strictObject({
      branchId: f.mongoId(lang),
    }),
    headers: f.header(),
  });
