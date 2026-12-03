import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import { BranchStatusEnum } from "../../common/enum/index.js";
import { periodQuery } from "../common/common.schema.js";

export const listBranchesSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      status: z.enum(Object.values(BranchStatusEnum)).optional(),
    }),
    headers: f.header(),
  });

export const branchIdSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    headers: f.header(),
  });

export const createBranchSchema = (lang) =>
  z.object({
    body: z.strictObject({
      name: f.name(lang),
      address: z.string().trim().min(3).max(300),
      phone: f.phone(lang),
      receiptHeader: f.optionalText(300),
      receiptFooter: f.optionalText(300),
    }),
    headers: f.header(),
  });

export const updateBranchSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      name: f.name(lang).optional(),
      address: z.string().trim().min(3).max(300).optional(),
      phone: f.phone(lang).optional(),
      receiptHeader: f.optionalText(300),
      receiptFooter: f.optionalText(300),
    }),
    headers: f.header(),
  });

export const branchStatusSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({ status: z.enum(Object.values(BranchStatusEnum)) }),
    headers: f.header(),
  });

export const compareBranchesSchema = (lang) =>
  z.object({
    query: z.strictObject(periodQuery(lang)),
    headers: f.header(),
  });
