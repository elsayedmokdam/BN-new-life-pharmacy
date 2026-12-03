import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";

export const previewDailyClosingSchema = (lang) =>
  z.object({
    query: z.strictObject({
      branchId: f.mongoId(lang),
      closingDate: f.optionalDate(lang),
      date: f.optionalDate(lang),
      openingCashMinor: f.optionalMinor(lang, { min: 0 }),
      actualCashMinor: f.optionalMinor(lang, { min: 0 }),
    }),
    headers: f.header(),
  });

export const createDailyClosingSchema = (lang) =>
  z.object({
    body: z.strictObject({
      branchId: f.mongoId(lang),
      closingDate: f.optionalDate(lang),
      businessDate: f.optionalDate(lang),
      openingCashMinor: f.optionalMinor(lang, { min: 0 }),
      actualCashMinor: f.minor(lang, { min: 0, name: "Actual cash counted" }),
      notes: f.optionalText(1000),
      idempotencyKey: f.optionalText(64),
    }),
    headers: f.header(),
  });

export const listDailyClosingsSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      closingDate: f.optionalDate(lang),
      businessDate: f.optionalDate(lang),
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
      status: z.enum(["closed", "reopened"]).optional(),
    }),
    headers: f.header(),
  });

export const reopenDailyClosingSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      reason: z.string().trim().min(3, "Reason is required").max(500),
    }),
    headers: f.header(),
  });

export const dailyClosingIdSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    query: z
      .strictObject({
        lang: z.enum(["ar", "en"]).optional(),
      })
      .optional(),
    headers: f.header(),
  });
