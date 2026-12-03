import { z } from "zod";
import { CustomerTypeEnum } from "../../common/enum/index.js";
import { generalValidationFields as f } from "../../common/validation.js";

const customerTypeValues = Object.values(CustomerTypeEnum);

export const listCustomersSchema = () =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      phone: z.string().trim().max(30).optional(),
      code: z.string().trim().max(12).optional(),
      balanceFilter: z.enum(["debt", "credit", "zero"]).optional(),
      customerType: z.enum(customerTypeValues).optional(),
      status: z.enum(["active", "inactive"]).optional(),
    }),
    headers: f.header(),
  });

export const createCustomerSchema = (lang) =>
  z.object({
    body: z.strictObject({
      phone: f.phone(lang),
      name: f.optionalText(120),
      customerType: z.enum(customerTypeValues).default(CustomerTypeEnum.INDIVIDUAL),
      address: f.optionalText(300),
      notes: f.optionalText(1000),
    }),
    headers: f.header(),
  });

export const updateCustomerSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      phone: f.optionalPhone(lang),
      name: f.optionalText(120),
      customerType: z.enum(customerTypeValues).optional(),
      address: f.optionalText(300),
      notes: f.optionalText(1000),
      status: z.enum(["active", "inactive"]).optional(),
    }),
    headers: f.header(),
  });

export const customerIdSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    query: z.strictObject({ ...f.pagination }).optional(),
    headers: f.header(),
  });

export const recordCustomerCollectionSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      branchId: f.mongoId(lang),
      amountMinor: f.minor(lang, { min: 1, name: "Collection amount" }),
      paymentMethod: f.paymentMethod(lang),
      referenceNumber: f.optionalText(100),
      notes: f.optionalText(500),
      idempotencyKey: f.optionalText(64),
    }),
    headers: f.header(),
  });

export const adjustCustomerBalanceSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      branchId: f.optionalId(lang),
      deltaMinor: z.coerce
        .number()
        .int()
        .refine((v) => v !== 0, "Adjustment amount cannot be zero"),
      reason: z.string().trim().min(3).max(500),
      idempotencyKey: f.optionalText(64),
    }),
    headers: f.header(),
  });
