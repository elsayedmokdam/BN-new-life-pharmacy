import mongoose from "mongoose";
import { WhatsappFrequencyEnum } from "../../common/enum/index.js";

const notificationSettingSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      unique: true,
      immutable: true,
    },
    inAppEnabled: { type: Boolean, default: true },
    lowStockAlerts: { type: Boolean, default: true },
    expiryAlerts: { type: Boolean, default: true },
    deadStockAlerts: { type: Boolean, default: true },
    handoverDiscrepancyAlerts: { type: Boolean, default: true },
    subscriptionAlerts: { type: Boolean, default: true },
    shiftLateAlerts: { type: Boolean, default: true },
    deliveryAlerts: { type: Boolean, default: true },
    payrollApprovalAlerts: { type: Boolean, default: true },

    // WhatsApp Business API integration settings
    whatsappEnabled: { type: Boolean, default: false },
    whatsappPhone: { type: String, trim: true, maxlength: 25 },
    whatsappFrequency: {
      type: String,
      enum: Object.values(WhatsappFrequencyEnum),
      default: WhatsappFrequencyEnum.WEEKLY,
    },
    whatsappDeadStockEnabled: { type: Boolean, default: true },
    whatsappInventoryAlertsEnabled: { type: Boolean, default: true },
    whatsappSubscriptionAlertsEnabled: { type: Boolean, default: true },
    whatsappSalesConfirmationsEnabled: { type: Boolean, default: false },
    whatsappDeliveryUpdatesEnabled: { type: Boolean, default: false },
    lastWhatsappDeadStockSentAt: Date,
  },
  {
    collection: "notification_settings",
    timestamps: true,
    strict: true,
  },
);

export const NotificationSettingModel =
  mongoose.models.notification_settings ||
  mongoose.model("notification_settings", notificationSettingSchema);
