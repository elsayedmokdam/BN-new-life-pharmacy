import { z } from "zod";
import { MedicineRankEnum } from "../../common/enum/index.js";
import { generalValidationFields as f } from "../../common/validation.js";

export const medicineProfitabilitySchema = (lang) =>
  z.object({
    query: z.strictObject({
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
      rank: z.enum(Object.values(MedicineRankEnum)).optional(),
      search: z.string().trim().max(120).optional(),
      sortBy: z
        .enum(["grossProfit", "profitMargin", "unitsSold", "netRevenue"])
        .optional(),
      minMarginUnits: z.coerce.number().int().min(1).max(10000).optional(),
      topLimit: z.coerce.number().int().min(1).max(50).optional(),
    }),
    headers: f.header(),
  });
