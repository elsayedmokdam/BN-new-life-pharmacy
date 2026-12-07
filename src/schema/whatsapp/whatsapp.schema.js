import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import {
  WhatsappConnectionStatusEnum,
  WhatsappEventTypeEnum,
  WhatsappFrequencyEnum,
  WhatsappMessageStatusEnum,
} from "../../common/enum/index.js";

export const updateNotificationSettingsSchema = (lang) =>
  z.object({
    body: z.strictObject({
      inAppEnabled: z.boolean().optional(),
      lowStockAlerts: z.boolean().optional(),
      expiryAlerts: z.boolean().optional(),
      deadStockAlerts: z.boolean().optional(),
      handoverDiscrepancyAlerts: z.boolean().optional(),
      subscriptionAlerts: z.boolean().optional(),
      shiftLateAlerts: z.boolean().optional(),
      deliveryAlerts: z.boolean().optional(),
      payrollApprovalAlerts: z.boolean().optional(),
      whatsappEnabled: z.boolean().optional(),
      whatsappPhone: f.optionalPhone(lang),
      whatsappFrequency: z.enum(Object.values(WhatsappFrequencyEnum)).optional(),
      whatsappDeadStockEnabled: z.boolean().optional(),
      whatsappInventoryAlertsEnabled: z.boolean().optional(),
      whatsappSubscriptionAlertsEnabled: z.boolean().optional(),
      whatsappSalesConfirmationsEnabled: z.boolean().optional(),
      whatsappDeliveryUpdatesEnabled: z.boolean().optional(),
    }),
    headers: f.header(),
  });

export const completeEmbeddedSignupSchema = () =>
  z.object({
    body: z.strictObject({
      code: z.string().trim().min(4).max(4096),
      state: z.string().trim().min(16).max(256),
      wabaId: z.string().trim().max(64).optional().default(""),
      phoneNumberId: z.string().trim().max(64).optional().default(""),
      redirectUri: z.string().trim().url().max(500).optional(),
    }),
    headers: f.header(),
  });

export const updateWhatsappTemplatesSchema = () =>
  z.object({
    body: z.strictObject({
      templates: z
        .array(
          z.strictObject({
            eventType: z.enum(Object.values(WhatsappEventTypeEnum)),
            templateName: z
              .string()
              .trim()
              .min(1)
              .max(128)
              .regex(
                /^[a-z0-9_]+$/,
                "Meta template names must contain lowercase letters, numbers, and underscores only",
              ),
            languageCode: z.string().trim().min(2).max(16).default("ar"),
            category: z
              .enum(["UTILITY", "MARKETING", "AUTHENTICATION"])
              .default("UTILITY"),
            enabled: z.boolean().default(true),
          }),
        )
        .max(25),
    }),
    headers: f.header(),
  });

export const sendTenantWhatsappTestSchema = (lang) =>
  z.object({
    body: z
      .strictObject({
        recipientPhone: f.optionalPhone(lang),
        templateName: z.string().trim().max(128).optional(),
        languageCode: z.string().trim().min(2).max(16).optional(),
      })
      .optional()
      .default({}),
    headers: f.header(),
  });

export const listWhatsappMessagesSchema = () =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      status: z.enum(Object.values(WhatsappMessageStatusEnum)).optional(),
      direction: z.enum(["outbound", "inbound"]).optional(),
      eventType: z.enum(Object.values(WhatsappEventTypeEnum)).optional(),
    }),
    headers: f.header(),
  });

export const adminWhatsappOverviewSchema = () =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      status: z.enum(Object.values(WhatsappConnectionStatusEnum)).optional(),
    }),
    headers: f.header(),
  });
