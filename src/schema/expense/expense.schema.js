import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";

export const createExpenseCategorySchema = (lang) =>
  z.object({
    body: z.strictObject({
      name: f.name(lang),
      nameAr: f.optionalText(80),
    }),
    headers: f.header(),
  });

export const updateExpenseCategorySchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      name: f.name(lang).optional(),
      nameAr: f.optionalText(80),
      status: z.enum(["active", "inactive"]).optional(),
    }),
    headers: f.header(),
  });

export const listExpensesSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      categoryId: f.optionalId(lang),
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
    }),
    headers: f.header(),
  });

export const createExpenseSchema = (lang) =>
  z.object({
    body: z.strictObject({
      branchId: f.mongoId(lang),
      categoryId: f.mongoId(lang),
      amountMinor: f.minor(lang, { min: 1, name: "Expense amount" }),
      expenseDate: f.date(lang),
      paidFromDrawer: z
        .preprocess((v) => v === true || v === "true", z.boolean())
        .default(false),
      paymentMethod: f.cashPaymentMethod(lang),
      description: z.string().trim().max(1000).optional().default(""),
      otherDescription: z.string().trim().max(1000).optional().default(""),
    }),
    headers: f.header(),
  });

export const updateExpenseSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      categoryId: f.optionalId(lang),
      amountMinor: f.optionalMinor(lang, { min: 1 }),
      expenseDate: f.optionalDate(lang),
      description: z.string().trim().max(1000).optional(),
      otherDescription: z.string().trim().max(1000).optional(),
    }),
    headers: f.header(),
  });

export const voidExpenseSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      reason: z.string().trim().min(3, "Reason is required").max(500),
    }),
    headers: f.header(),
  });
