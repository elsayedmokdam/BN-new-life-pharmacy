import { z } from "zod";
import {
  ForecastAlertLevelEnum,
  ForecastDataQualityEnum,
} from "../../common/enum/index.js";
import { generalValidationFields as f } from "../../common/validation.js";

export const listForecastsSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      alertLevel: z.enum(Object.values(ForecastAlertLevelEnum)).optional(),
      dataQuality: z.enum(Object.values(ForecastDataQualityEnum)).optional(),
      needsReorder: z.enum(["true", "false"]).optional(),
      alertsOnly: z.enum(["true", "false"]).optional(),
      sortBy: z
        .enum(["urgency", "daysRemaining", "avgDailySales", "stock", "reorder"])
        .optional(),
    }),
    headers: f.header(),
  });

export const forecastSummarySchema = (lang) =>
  z.object({
    query: z.strictObject({
      branchId: f.optionalId(lang),
    }),
    headers: f.header(),
  });

export const forecastDetailSchema = (lang) =>
  z.object({
    params: z.strictObject({
      branchId: f.mongoId(lang),
      medicineId: f.mongoId(lang),
    }),
    headers: f.header(),
  });

export const recalculateForecastsSchema = (lang) =>
  z.object({
    body: z.strictObject({
      branchId: f.optionalId(lang),
      medicineId: f.optionalId(lang),
    }),
    headers: f.header(),
  });

const nullableIntRange = (min, max) =>
  z
    .union([z.coerce.number().int().min(min).max(max), z.null()])
    .optional();

export const updateMedicineForecastSettingsSchema = (lang) =>
  z.object({
    params: z.strictObject({
      medicineId: f.mongoId(lang),
    }),
    body: z.strictObject({
      analysisPeriodDays: nullableIntRange(30, 180),
      leadTimeDays: nullableIntRange(0, 180),
      safetyStockDays: nullableIntRange(0, 180),
      desiredCoverageDays: nullableIntRange(7, 365),
      alertsEnabled: z.boolean().optional(),
    }),
    headers: f.header(),
  });
