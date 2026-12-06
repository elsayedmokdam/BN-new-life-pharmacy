import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import { LocaleCodeEnum, ThemeEnum } from "../../common/enum/index.js";

const optionalUrl = () =>
  z
    .string()
    .trim()
    .max(200)
    .refine(
      (v) => v === "" || /^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(v),
      "Must be a valid http:// or https:// URL",
    )
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

const optionalNullableText = (max) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

const optionalNullableEmail = () =>
  z
    .string()
    .trim()
    .max(120)
    .refine(
      (v) => v === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
      "Invalid email address",
    )
    .transform((v) => (v === "" ? null : v.toLowerCase()))
    .nullable()
    .optional();

const optionalNullablePhone = () =>
  z
    .string()
    .trim()
    .max(30)
    .refine(
      (v) => v === "" || /^[+\d][\d\s\-()]{5,24}$/.test(v),
      "Invalid phone number",
    )
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

const socialLinksSchema = z
  .strictObject({
    facebook: optionalUrl(),
    instagram: optionalUrl(),
    whatsapp: optionalNullablePhone(),
  })
  .optional();

export const updatePharmacyProfileSchema = (lang) =>
  z.object({
    body: z
      .strictObject({
        displayName: z
          .string()
          .trim()
          .min(2, "Pharmacy display name must be at least 2 characters")
          .max(120)
          .optional(),
        businessName: z
          .string()
          .trim()
          .min(2, "Pharmacy display name must be at least 2 characters")
          .max(120)
          .optional(),
        commercialName: optionalNullableText(140),
        primaryPhone: optionalNullablePhone(),
        businessPhone: optionalNullablePhone(),
        alternativePhone: optionalNullablePhone(),
        email: optionalNullableEmail(),
        businessEmail: optionalNullableEmail(),
        address: optionalNullableText(300),
        businessAddress: optionalNullableText(300),
        taxRegistrationNumber: optionalNullableText(60),
        commercialRegistrationNumber: optionalNullableText(60),
        website: optionalUrl(),
        socialLinks: socialLinksSchema,
        receiptHeader: optionalNullableText(300),
        receiptFooter: optionalNullableText(300),
        additionalNotes: optionalNullableText(1000),
      })
      .refine(
        (b) => {
          const name = (b.displayName ?? b.businessName ?? "").trim();
          return name.length >= 2;
        },
        {
          message: "Pharmacy display name is required (min 2 characters)",
          path: ["displayName"],
        },
      ),
    headers: f.header(),
  });

export const updateWorkspaceVisibilitySchema = () =>
  z.object({
    body: z.strictObject({
      hiddenNavSections: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
      hiddenDashboardWidgets: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
      navOrder: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
    }),
    headers: f.header(),
  });

export const updateBusinessSettingsSchema = (lang) =>
  z.object({
    body: z.strictObject({
      businessName: f.name(lang).optional(),
      displayName: f.name(lang).optional(),
      commercialName: optionalNullableText(140),
      businessPhone: optionalNullablePhone(),
      alternativePhone: optionalNullablePhone(),
      businessEmail: optionalNullableEmail(),
      businessAddress: optionalNullableText(300),
      taxRegistrationNumber: optionalNullableText(60),
      commercialRegistrationNumber: optionalNullableText(60),
      website: optionalUrl(),
      socialLinks: socialLinksSchema,
      additionalNotes: optionalNullableText(1000),
      currency: z.string().trim().min(3).max(10).optional(),
      timezone: z.string().trim().min(3).max(60).optional(),
      weekStartDay: z.coerce.number().int().min(0).max(6).optional(),
      defaultLanguage: z.enum(Object.values(LocaleCodeEnum)).optional(),
      defaultTheme: z.enum(Object.values(ThemeEnum)).optional(),
      receiptHeader: optionalNullableText(300),
      receiptFooter: optionalNullableText(300),
      shiftLateGraceMinutes: z.coerce.number().int().min(0).max(120).optional(),
    }),
    headers: f.header(),
  });

const forecastingSettingsSchema = z
  .strictObject({
    analysisPeriodDays: z.coerce.number().int().min(30).max(180).optional(),
    approachingLowDays: z.coerce.number().int().min(3).max(365).optional(),
    warningDays: z.coerce.number().int().min(2).max(364).optional(),
    criticalDays: z.coerce.number().int().min(1).max(363).optional(),
    defaultLeadTimeDays: z
      .union([z.coerce.number().int().min(0).max(180), z.null()])
      .optional(),
    defaultSafetyStockDays: z.coerce.number().int().min(0).max(180).optional(),
    defaultReorderCoverageDays: z.coerce
      .number()
      .int()
      .min(7)
      .max(365)
      .optional(),
  })
  .superRefine((fCfg, ctx) => {
    const crit = fCfg.criticalDays ?? 6;
    const warn = fCfg.warningDays ?? 14;
    const appr = fCfg.approachingLowDays ?? 30;
    if (
      (fCfg.criticalDays !== undefined ||
        fCfg.warningDays !== undefined ||
        fCfg.approachingLowDays !== undefined) &&
      !(crit < warn && warn < appr)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["criticalDays"],
        message:
          "Coverage thresholds must satisfy: Critical < Warning < Approaching Low",
      });
    }
  })
  .optional();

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
      forecasting: forecastingSettingsSchema,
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

export const updatePlatformContactSchema = () =>
  z.object({
    body: z.strictObject({
      platformDisplayName: optionalNullableText(120),
      platformDisplayNameAr: optionalNullableText(120),
      primaryPhone: optionalNullablePhone(),
      primaryPhoneEnabled: z.boolean().optional(),
      secondaryPhone: optionalNullablePhone(),
      secondaryPhoneEnabled: z.boolean().optional(),
      whatsappNumber: optionalNullablePhone(),
      whatsappEnabled: z.boolean().optional(),
      whatsappDefaultMessage: optionalNullableText(300),
      whatsappDefaultMessageAr: optionalNullableText(300),
      supportEmail: optionalNullableEmail(),
      supportEmailEnabled: z.boolean().optional(),
      salesContactName: optionalNullableText(100),
      salesPhone: optionalNullablePhone(),
      salesEmail: optionalNullableEmail(),
      salesWhatsapp: optionalNullablePhone(),
      salesContactEnabled: z.boolean().optional(),
      technicalSupportName: optionalNullableText(100),
      technicalSupportPhone: optionalNullablePhone(),
      technicalSupportEmail: optionalNullableEmail(),
      technicalSupportWhatsapp: optionalNullablePhone(),
      technicalSupportEnabled: z.boolean().optional(),
      workingHours: optionalNullableText(200),
      workingHoursAr: optionalNullableText(200),
      availabilityMessage: optionalNullableText(300),
      availabilityMessageAr: optionalNullableText(300),
      websiteUrl: optionalUrl(),
      websiteUrlEnabled: z.boolean().optional(),
      supportUrl: optionalUrl(),
      supportUrlEnabled: z.boolean().optional(),
      welcomeMessage: optionalNullableText(500),
      welcomeMessageAr: optionalNullableText(500),
      showOnSignInPage: z.boolean().optional(),
    }),
    headers: f.header(),
  });
