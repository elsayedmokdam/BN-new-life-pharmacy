import { z } from "zod";
import { TransferStatusEnum } from "../../common/enum/index.js";
import { generalValidationFields as f } from "../../common/validation.js";

export const listTransfersSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      status: z.enum(Object.values(TransferStatusEnum)).optional(),
    }),
    headers: f.header(),
  });

export const createTransferSchema = (lang) =>
  z.object({
    body: z
      .strictObject({
        sourceBranchId: f.mongoId(lang),
        destinationBranchId: f.mongoId(lang),
        items: z
          .array(
            z.strictObject({
              medicineId: f.mongoId(lang),
              quantity: f.positiveInt(lang),
            }),
          )
          .min(1)
          .max(100),
        reason: z.string().trim().max(500).optional(),
        idempotencyKey: z.string().trim().min(4).max(120).optional(),
      })
      .refine((d) => d.sourceBranchId !== d.destinationBranchId, {
        message: "Source and destination branches must be different",
        path: ["destinationBranchId"],
      }),
    headers: f.header(),
  });

export const rejectTransferSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      reason: z.string().trim().min(3).max(500),
    }),
    headers: f.header(),
  });

export const transferIdParamSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    headers: f.header(),
  });

export const updateStockThresholdSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      minStockThreshold: f.nonNegInt(lang).optional(),
      suggestedReorderQty: f.nonNegInt(lang).optional(),
    }),
    headers: f.header(),
  });
