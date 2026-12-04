import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import {
  DeductionTreatmentEnum,
  EmployeeAdjustmentStatusEnum,
  EmployeeAdjustmentTypeEnum,
  PaymentMethodEnum,
  SalaryFrequencyEnum,
} from "../../common/enum/index.js";

export const upsertSalarySchema = (lang) =>
  z.object({
    params: z.strictObject({ employeeId: f.mongoId(lang) }),
    body: z.strictObject({
      baseSalaryMinor: f.minor(lang, { min: 0, name: "Base salary" }),
      salaryFrequency: z
        .enum(Object.values(SalaryFrequencyEnum))
        .default(SalaryFrequencyEnum.MONTHLY),
      effectiveFrom: f.optionalDate(lang),
      notes: f.optionalText(1000),
    }),
    headers: f.header(),
  });

export const listAdjustmentsSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      employeeId: f.optionalId(lang),
      type: z.enum(Object.values(EmployeeAdjustmentTypeEnum)).optional(),
      status: z.enum(Object.values(EmployeeAdjustmentStatusEnum)).optional(),
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
    }),
    headers: f.header(),
  });

export const createAdjustmentSchema = (lang) =>
  z.object({
    body: z.strictObject({
      employeeId: f.mongoId(lang),
      branchId: f.optionalId(lang),
      type: z.enum(Object.values(EmployeeAdjustmentTypeEnum)),
      deductionTreatment: z
        .enum(Object.values(DeductionTreatmentEnum))
        .nullable()
        .optional(),
      amountMinor: f.minor(lang, { min: 1, name: "Adjustment amount" }),
      reason: z
        .string()
        .trim()
        .min(3, "Reason must be at least 3 characters")
        .max(1000),
      effectiveDate: f.optionalDate(lang),
      idempotencyKey: f.optionalText(64),
    }),
    headers: f.header(),
  });

export const approveAdjustmentSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      decisionReason: f.optionalText(500),
      branchId: f.optionalId(lang),
      collectCashNow: z.boolean().optional().default(false),
    }),
    headers: f.header(),
  });

export const rejectOrReverseAdjustmentSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      reason: z
        .string()
        .trim()
        .min(3, "Reason must be at least 3 characters")
        .max(500),
    }),
    headers: f.header(),
  });

export const recordPayrollPaymentSchema = (lang) =>
  z.object({
    params: z.strictObject({ employeeId: f.mongoId(lang) }),
    body: z.strictObject({
      periodLabel: f.optionalText(40),
      baseSalaryComponentMinor: f
        .minor(lang, { min: 0, name: "Base salary component" })
        .default(0),
      adjustmentIds: z.array(f.mongoId(lang)).max(100).optional().default([]),
      paymentMethod: z
        .enum(Object.values(PaymentMethodEnum))
        .default(PaymentMethodEnum.CASH),
      paidFromDrawer: z.boolean().optional().default(false),
      branchId: f.optionalId(lang),
      referenceNumber: f.optionalText(100),
      paidAt: f.optionalDate(lang),
      notes: f.optionalText(1000),
      idempotencyKey: f.optionalText(64),
    }),
    headers: f.header(),
  });

export const employeeStatementSchema = (lang) =>
  z.object({
    params: z.strictObject({ employeeId: f.mongoId(lang) }),
    query: z.strictObject({
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
      lang: z.enum(["ar", "en"]).optional().default("ar"),
    }),
    headers: f.header(),
  });
