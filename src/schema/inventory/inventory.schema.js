import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import {
  BatchStatusEnum,
  StockAdjustmentTypeEnum,
  StockMovementTypeEnum,
  StockStatusEnum,
} from "../../common/enum/index.js";

export const listInventorySchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      stockStatus: z.enum(Object.values(StockStatusEnum)).optional(),
    }),
    headers: f.header(),
  });

export const availabilitySchema = (lang) =>
  z.object({
    query: z.strictObject({
      medicineId: f.optionalId(lang),
      search: z.string().trim().max(120).optional(),
      barcode: z.string().trim().max(64).optional(),
    }),
    headers: f.header(),
  });

export const listBatchesSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      medicineId: f.optionalId(lang),
      status: z.enum(Object.values(BatchStatusEnum)).optional(),
      expiringWithinDays: z.coerce.number().int().min(1).max(730).optional(),
      expiredOnly: z.enum(["true", "false"]).optional(),
    }),
    headers: f.header(),
  });

export const listMovementsSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      medicineId: f.optionalId(lang),
      type: z.enum(Object.values(StockMovementTypeEnum)).optional(),
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
    }),
    headers: f.header(),
  });

export const createAdjustmentSchema = (lang) =>
  z.object({
    body: z.strictObject({
      branchId: f.mongoId(lang),
      medicineId: f.mongoId(lang),
      batchId: f.optionalId(lang),
      adjustmentType: z.enum([
        StockAdjustmentTypeEnum.POSITIVE,
        StockAdjustmentTypeEnum.NEGATIVE,
        StockAdjustmentTypeEnum.DAMAGED,
        StockAdjustmentTypeEnum.EXPIRED,
        StockAdjustmentTypeEnum.MISSING,
        StockAdjustmentTypeEnum.PHYSICAL_CORRECTION,
      ]),
      quantityDelta: z.coerce
        .number()
        .int()
        .refine((n) => n !== 0, "Quantity difference cannot be zero"),
      unitCostMinor: f.optionalMinor(lang, { min: 0 }),
      expiryDate: f.optionalDate(lang),
      batchNumber: f.optionalText(80),
      reason: z.string().trim().min(3, "Reason is required").max(1000),
    }),
    headers: f.header(),
  });

export const removeStockSchema = (lang) =>
  z.object({
    body: z
      .strictObject({
        branchId: f.mongoId(lang),
        medicineId: f.mongoId(lang),
        batchId: f.optionalId(lang),
        quantity: z.coerce.number().int().min(1, "Quantity must be at least 1"),
        unitType: z.enum(["pack", "strip", "base"]).optional().default("base"),
        reasonCategory: z.enum([
          "damaged",
          "expired",
          "missing",
          "physical_correction",
          "other",
        ]),
        reason: z.string().trim().max(500).optional(),
        notes: z.string().trim().max(1000).optional(),
        idempotencyKey: z.string().trim().min(4).max(120).optional(),
      })
      .superRefine((body, ctx) => {
        if (
          body.reasonCategory === "other" &&
          (!body.reason || body.reason.trim().length < 3)
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["reason"],
            message: "Explanation is required when reason is 'other'",
          });
        }
      }),
    headers: f.header(),
  });

export const listAdjustmentsSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      medicineId: f.optionalId(lang),
      adjustmentType: z.enum(Object.values(StockAdjustmentTypeEnum)).optional(),
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
    }),
    headers: f.header(),
  });

export const resetInventorySchema = (lang) =>
  z.object({
    body: z
      .strictObject({
        scope: z.enum(["branch", "all_branches", "medicines"]),
        branchId: f.optionalId(lang),
        medicineIds: z.array(f.mongoId(lang)).min(1).max(200).optional(),
        confirmText: z.literal("RESET INVENTORY", {
          message: 'Type "RESET INVENTORY" to confirm stock reset',
        }),
        password: f.loginPassword(lang),
        reason: z.string().trim().min(5, "A detailed reason is required").max(1000),
      })
      .superRefine((body, ctx) => {
        if (body.scope === "branch" && !body.branchId) {
          ctx.addIssue({
            code: "custom",
            path: ["branchId"],
            message: "branchId is required when scope is 'branch'",
          });
        }
        if (body.scope === "medicines" && !body.medicineIds?.length) {
          ctx.addIssue({
            code: "custom",
            path: ["medicineIds"],
            message: "medicineIds is required when scope is 'medicines'",
          });
        }
      }),
    headers: f.header(),
  });

export const expiryAlertSchema = (lang) =>
  z.object({
    query: z.strictObject({
      branchId: f.optionalId(lang),
      days: z.coerce.number().int().min(1).max(730).optional(),
    }),
    headers: f.header(),
  });

export const deadStockSchema = (lang) =>
  z.object({
    query: z.strictObject({
      branchId: f.optionalId(lang),
      days: z.coerce.number().int().min(7).max(730).optional(),
      ...f.pagination,
    }),
    headers: f.header(),
  });
