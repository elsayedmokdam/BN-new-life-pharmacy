import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import { WhatsappFrequencyEnum } from "../../common/enum/index.js";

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
    }),
    headers: f.header(),
  });
