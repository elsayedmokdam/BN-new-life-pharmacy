import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import { DiscrepancyStatusEnum, ShiftStatusEnum } from "../../common/enum/index.js";

export const openShiftSchema = (lang) =>
  z.object({
    body: z.strictObject({
      branchId: f.mongoId(lang),
      openingCashMinor: f.minor(lang, { min: 0, name: "Opening cash" }),
    }),
    headers: f.header(),
  });

export const currentShiftSchema = (lang) =>
  z.object({
    query: z.strictObject({
      branchId: f.optionalId(lang),
    }),
    headers: f.header(),
  });

export const cashMovementSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      type: z.enum(["deposit", "withdrawal"]),
      amountMinor: f.minor(lang, { min: 1, name: "Amount" }),
      paymentMethod: f.cashPaymentMethod(lang),
      reason: z.string().trim().min(3, "Reason is required").max(500),
    }),
    headers: f.header(),
  });

export const handoverShiftSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      actualCashMinor: f.minor(lang, { min: 0, name: "Actual cash counted" }),
      notes: f.optionalText(1000),
      idempotencyKey: f.optionalText(64),
    }),
    headers: f.header(),
  });

export const listHandoversSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      employeeId: f.optionalId(lang),
      discrepancyStatus: z.enum(Object.values(DiscrepancyStatusEnum)).optional(),
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
    }),
    headers: f.header(),
  });

export const listShiftsSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      employeeId: f.optionalId(lang),
      status: z.enum(Object.values(ShiftStatusEnum)).optional(),
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
    }),
    headers: f.header(),
  });
