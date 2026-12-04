import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import { LocaleCodeEnum, ThemeEnum } from "../../common/enum/index.js";

export const updateBusinessSettingsSchema = (lang) =>
  z.object({
    body: z.strictObject({
      businessName: f.name(lang).optional(),
      businessPhone: f.optionalPhone(lang),
      businessAddress: f.optionalText(300),
      currency: z.string().trim().min(3).max(10).optional(),
      timezone: z.string().trim().min(3).max(60).optional(),
      weekStartDay: z.coerce.number().int().min(0).max(6).optional(),
      defaultLanguage: z.enum(Object.values(LocaleCodeEnum)).optional(),
      defaultTheme: z.enum(Object.values(ThemeEnum)).optional(),
      receiptHeader: f.optionalText(300),
      receiptFooter: f.optionalText(300),
      shiftLateGraceMinutes: z.coerce.number().int().min(0).max(120).optional(),
    }),
    headers: f.header(),
  });

export const updateInventorySettingsSchema = (lang) =>
  z.object({
    body: z.strictObject({
      defaultMinStockThreshold: f.nonNegInt(lang, { max: 100000 }).optional(),
      slowStockDays: z.coerce.number().int().min(7).max(365).optional(),
      expiryAlertDays: z
        .array(z.coerce.number().int().min(1).max(365))
        .min(1)
        .max(6)
        .optional(),
      posNearExpiryAlertDays: z.coerce.number().int().min(1).max(365).optional(),
      defaultMaxDiscountBps: f.rateBps(lang).optional(),
      allowAnonymousReturns: z.boolean().optional(),
    }),
    headers: f.header(),
  });

export const updatePlatformSettingsSchema = (lang) =>
  z.object({
    body: z.strictObject({
      businessName: f.name(lang).optional(),
      currency: z.string().trim().min(3).max(10).optional(),
      timezone: z.string().trim().min(3).max(60).optional(),
      defaultLanguage: z.enum(Object.values(LocaleCodeEnum)).optional(),
      defaultTheme: z.enum(Object.values(ThemeEnum)).optional(),
      subscriptionGraceDays: z.coerce.number().int().min(0).max(60).optional(),
      ocrGloballyEnabled: z.boolean().optional(),
      whatsappGloballyEnabled: z.boolean().optional(),
    }),
    headers: f.header(),
  });
