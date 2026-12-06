import { z } from "zod";
import {
  TransferDiscrepancyResolutionEnum,
  TransferStatusEnum,
} from "../../common/enum/index.js";
import { generalValidationFields as f } from "../../common/validation.js";

export const listTransfersSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      sourceBranchId: f.optionalId(lang),
      destinationBranchId: f.optionalId(lang),
      direction: z.enum(["all", "incoming", "outgoing"]).optional(),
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
              unitType: z.enum(["pack", "strip", "base"]).optional(),
            }),
          )
          .min(1)
          .max(100),
        referenceCode: z.string().trim().max(80).optional(),
        reason: z.string().trim().max(500).optional(),
        notes: z.string().trim().max(1000).optional(),
        saveAsDraft: z.boolean().optional(),
        idempotencyKey: z.string().trim().min(4).max(120).optional(),
      })
      .refine((d) => d.sourceBranchId !== d.destinationBranchId, {
        message: "Source and destination branches must be different",
        path: ["destinationBranchId"],
      }),
    headers: f.header(),
  });

export const dispatchTransferSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z
      .strictObject({
        notes: z.string().trim().max(500).optional(),
        idempotencyKey: z.string().trim().min(4).max(120).optional(),
      })
      .optional()
      .default({}),
    headers: f.header(),
  });

export const receiveTransferSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      items: z
        .array(
          z.strictObject({
            medicineId: f.mongoId(lang),
            receivedQuantity: f.nonNegInt(lang),
            damagedQuantity: f.nonNegInt(lang).optional().default(0),
            missingQuantity: f.nonNegInt(lang).optional().default(0),
            discrepancyReason: z.string().trim().max(500).optional(),
          }),
        )
        .min(1)
        .max(100),
      notes: z.string().trim().max(500).optional(),
      idempotencyKey: z.string().trim().min(4).max(120).optional(),
    }),
    headers: f.header(),
  });

export const resolveDiscrepancySchema = (lang) =>
  z.object({
    params: z.strictObject({
      id: f.mongoId(lang),
      discrepancyId: f.mongoId(lang),
    }),
    body: z.strictObject({
      resolutionType: z.enum(Object.values(TransferDiscrepancyResolutionEnum)),
      resolutionNotes: z.string().trim().min(3).max(500),
    }),
    headers: f.header(),
  });

export const cancelTransferSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      reason: z.string().trim().min(3).max(500),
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
