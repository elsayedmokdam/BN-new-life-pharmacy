import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import { ReportKindEnum } from "../../common/enum/index.js";

const reportFilters = (lang) => ({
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
  branchId: f.optionalId(lang),
  supplierId: f.optionalId(lang),
  employeeId: f.optionalId(lang),
  categoryId: f.optionalId(lang),
  lang: z.enum(["ar", "en"]).optional(),
});

export const reportQuerySchema = (lang) =>
  z.object({
    query: z.strictObject(reportFilters(lang)),
    headers: f.header(),
  });

export const reportExportSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...reportFilters(lang),
      report: z.enum(Object.values(ReportKindEnum)),
    }),
    headers: f.header(),
  });
