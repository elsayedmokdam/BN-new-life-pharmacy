import mongoose from "mongoose";
import {
  CostPolicyEnum,
  LocaleCodeEnum,
  ThemeEnum,
} from "../../common/enum/index.js";
import {
  BUSINESS_NAME,
  BUSINESS_TIMEZONE,
  CURRENCY,
  DEFAULT_LANGUAGE,
  DEFAULT_THEME,
  SUBSCRIPTION_GRACE_DAYS,
  WEEK_START_DAY,
} from "../../config.js";

// Supports BOTH:
// - Platform singleton: { scope: "platform", ownerId: null }
// - Tenant settings:    { scope: "tenant", ownerId: <owner ObjectId> }
const settingSchema = new mongoose.Schema(
  {
    scope: {
      type: String,
      enum: ["platform", "tenant"],
      required: true,
      immutable: true,
    },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
      immutable: true,
    },
    // Business Settings
    businessName: { type: String, default: BUSINESS_NAME, trim: true, maxlength: 120 },
    businessPhone: { type: String, trim: true, maxlength: 30 },
    businessAddress: { type: String, trim: true, maxlength: 300 },
    currency: { type: String, default: CURRENCY, uppercase: true, trim: true, maxlength: 10 },
    timezone: { type: String, default: BUSINESS_TIMEZONE, trim: true, maxlength: 60 },
    weekStartDay: { type: Number, default: WEEK_START_DAY, min: 0, max: 6 },
    defaultLanguage: {
      type: String,
      enum: Object.values(LocaleCodeEnum),
      default: DEFAULT_LANGUAGE,
    },
    defaultTheme: {
      type: String,
      enum: Object.values(ThemeEnum),
      default: DEFAULT_THEME,
    },
    receiptHeader: { type: String, default: "Newlife Pharmacy", maxlength: 300 },
    receiptFooter: {
      type: String,
      default: "Thank you for visiting. Wishing you good health!",
      maxlength: 300,
    },
    shiftLateGraceMinutes: {
      type: Number,
      default: 15,
      min: 0,
      max: 120,
      validate: Number.isInteger,
    },

    // Inventory Settings
    defaultMinStockThreshold: { type: Number, default: 10, min: 0, validate: Number.isInteger },
    slowStockDays: { type: Number, default: 60, min: 7, max: 365, validate: Number.isInteger },
    expiryAlertDays: { type: [Number], default: [30, 60, 90] },
    posNearExpiryAlertDays: {
      type: Number,
      default: 90,
      min: 1,
      max: 365,
      validate: Number.isInteger,
    },
    costPolicy: {
      type: String,
      enum: Object.values(CostPolicyEnum),
      default: CostPolicyEnum.WEIGHTED_AVERAGE,
    },

    // Sales & Returns Policies
    defaultMaxDiscountBps: { type: Number, default: 1000, min: 0, max: 10000, validate: Number.isInteger },
    allowAnonymousReturns: { type: Boolean, default: true },

    // Platform Settings (scope = "platform")
    subscriptionGraceDays: {
      type: Number,
      default: SUBSCRIPTION_GRACE_DAYS,
      min: 0,
      max: 60,
    },
    ocrGloballyEnabled: { type: Boolean, default: true },
    whatsappGloballyEnabled: { type: Boolean, default: true },

    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
  },
  {
    collection: "settings",
    timestamps: true,
    strict: true,
  },
);

settingSchema.index({ scope: 1, ownerId: 1 }, { unique: true });

export const SettingModel =
  mongoose.models.settings || mongoose.model("settings", settingSchema);
