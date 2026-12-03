import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";

export const periodQuery = (lang) => ({
  period: z
    .enum([
      "today",
      "yesterday",
      "this_week",
      "this_month",
      "last_month",
      "custom",
      "all",
    ])
    .optional(),
  from: f.optionalDate(lang),
  to: f.optionalDate(lang),
});

export const dashboardSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...periodQuery(lang),
      branchId: f.optionalId(lang),
      employeeId: f.optionalId(lang),
    }),
    headers: f.header(),
  });

export const listNotificationsSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      unread: z.enum(["true", "false"]).optional(),
      status: z.enum(["active", "resolved"]).optional(),
      type: z.string().max(60).optional(),
    }),
    headers: f.header(),
  });

export const idSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    headers: f.header(),
  });

export const listActivitySchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      action: z.string().max(60).optional(),
      entityType: z.string().max(40).optional(),
      entityId: f.optionalId(lang),
      branchId: f.optionalId(lang),
      userId: f.optionalId(lang),
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
    }),
    headers: f.header(),
  });
