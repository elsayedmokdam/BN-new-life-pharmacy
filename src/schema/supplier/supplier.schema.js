import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import { SupplierStatusEnum } from "../../common/enum/index.js";

export const listSuppliersSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      status: z.enum(Object.values(SupplierStatusEnum)).optional(),
    }),
    headers: f.header(),
  });

export const supplierIdSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    headers: f.header(),
  });

export const createSupplierSchema = (lang) =>
  z.object({
    body: z.strictObject({
      name: f.name(lang),
      phone: f.optionalPhone(lang),
      email: z.preprocess(
        (v) => (v === "" ? undefined : v),
        f.email(lang).optional(),
      ),
      address: f.optionalText(300),
      notes: f.optionalText(1000),
    }),
    headers: f.header(),
  });

export const updateSupplierSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      name: f.name(lang).optional(),
      phone: f.optionalPhone(lang),
      email: z.preprocess(
        (v) => (v === "" ? undefined : v),
        f.email(lang).optional(),
      ),
      address: f.optionalText(300),
      notes: f.optionalText(1000),
      status: z.enum(Object.values(SupplierStatusEnum)).optional(),
    }),
    headers: f.header(),
  });
