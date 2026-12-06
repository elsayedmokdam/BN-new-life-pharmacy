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
    // Business Settings & Tenant Pharmacy Profile / Branding
    businessName: { type: String, default: BUSINESS_NAME, trim: true, maxlength: 120 },
    commercialName: { type: String, trim: true, maxlength: 140, default: null },
    businessPhone: { type: String, trim: true, maxlength: 30 },
    alternativePhone: { type: String, trim: true, maxlength: 30, default: null },
    businessEmail: { type: String, trim: true, lowercase: true, maxlength: 120, default: null },
    businessAddress: { type: String, trim: true, maxlength: 300 },
    taxRegistrationNumber: { type: String, trim: true, maxlength: 60, default: null },
    commercialRegistrationNumber: { type: String, trim: true, maxlength: 60, default: null },
    website: { type: String, trim: true, maxlength: 200, default: null },
    socialLinks: {
      type: new mongoose.Schema(
        {
          facebook: { type: String, trim: true, maxlength: 200, default: null },
          instagram: { type: String, trim: true, maxlength: 200, default: null },
          whatsapp: { type: String, trim: true, maxlength: 60, default: null },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    additionalNotes: { type: String, trim: true, maxlength: 1000, default: null },
    logoFileId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "files",
      default: null,
    },
    logoUpdatedAt: { type: Date, default: null },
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

    // Inventory Settings (defaultMinStockThreshold retained for backward compatibility; predictive forecasting is the active source of truth)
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
    forecasting: {
      type: new mongoose.Schema(
        {
          analysisPeriodDays: {
            type: Number,
            default: 90,
            min: 30,
            max: 180,
            validate: Number.isInteger,
          },
          approachingLowDays: {
            type: Number,
            default: 30,
            min: 3,
            max: 365,
            validate: Number.isInteger,
          },
          warningDays: {
            type: Number,
            default: 14,
            min: 2,
            max: 364,
            validate: Number.isInteger,
          },
          criticalDays: {
            type: Number,
            default: 6,
            min: 1,
            max: 363,
            validate: Number.isInteger,
          },
          weights: {
            type: [Number],
            default: () => [0.5, 0.3, 0.2],
          },
          defaultLeadTimeDays: {
            type: Number,
            default: null,
            min: 0,
            max: 180,
            validate: (v) => v === null || v === undefined || Number.isInteger(v),
          },
          defaultSafetyStockDays: {
            type: Number,
            default: 7,
            min: 0,
            max: 180,
            validate: Number.isInteger,
          },
          defaultReorderCoverageDays: {
            type: Number,
            default: 30,
            min: 7,
            max: 365,
            validate: Number.isInteger,
          },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    costPolicy: {
      type: String,
      enum: Object.values(CostPolicyEnum),
      default: CostPolicyEnum.WEIGHTED_AVERAGE,
    },

    // Sales & Returns Policies
    defaultMaxDiscountBps: { type: Number, default: 1000, min: 0, max: 10000, validate: Number.isInteger },
    allowAnonymousReturns: { type: Boolean, default: true },

    // Owner Workspace Section Visibility (UI customization ONLY — never alters permissions or subscription entitlements)
    workspaceVisibility: {
      type: new mongoose.Schema(
        {
          hiddenNavSections: { type: [String], default: () => [] },
          hiddenDashboardWidgets: { type: [String], default: () => [] },
          navOrder: { type: [String], default: () => [] },
          updatedAt: { type: Date, default: null },
        },
        { _id: false },
      ),
      default: () => ({}),
    },

    // Platform Settings (scope = "platform")
    subscriptionGraceDays: {
      type: Number,
      default: SUBSCRIPTION_GRACE_DAYS,
      min: 0,
      max: 60,
    },
    ocrGloballyEnabled: { type: Boolean, default: true },
    whatsappGloballyEnabled: { type: Boolean, default: true },

    // Centralized Super Admin Public Platform Contact Settings (scope = "platform")
    platformContact: {
      type: new mongoose.Schema(
        {
          platformDisplayName: { type: String, trim: true, maxlength: 120, default: "New Life Pharmacy Platform" },
          platformDisplayNameAr: { type: String, trim: true, maxlength: 120, default: "إدارة منصة نيو لايف للصيدليات" },
          primaryPhone: { type: String, trim: true, maxlength: 30, default: null },
          primaryPhoneNormalized: { type: String, trim: true, maxlength: 20, default: null },
          primaryPhoneEnabled: { type: Boolean, default: true },
          secondaryPhone: { type: String, trim: true, maxlength: 30, default: null },
          secondaryPhoneNormalized: { type: String, trim: true, maxlength: 20, default: null },
          secondaryPhoneEnabled: { type: Boolean, default: true },
          whatsappNumber: { type: String, trim: true, maxlength: 30, default: null },
          whatsappDigits: { type: String, trim: true, maxlength: 20, default: null },
          whatsappEnabled: { type: Boolean, default: true },
          whatsappDefaultMessage: {
            type: String,
            trim: true,
            maxlength: 300,
            default: "Hello, I need assistance with my New Life Pharmacy account.",
          },
          whatsappDefaultMessageAr: {
            type: String,
            trim: true,
            maxlength: 300,
            default: "مرحباً، أحتاج إلى مساعدة بخصوص حسابي في منصة نيو لايف للصيدليات.",
          },
          supportEmail: { type: String, trim: true, lowercase: true, maxlength: 120, default: null },
          supportEmailEnabled: { type: Boolean, default: true },
          salesContactName: { type: String, trim: true, maxlength: 100, default: null },
          salesPhone: { type: String, trim: true, maxlength: 30, default: null },
          salesEmail: { type: String, trim: true, lowercase: true, maxlength: 120, default: null },
          salesWhatsapp: { type: String, trim: true, maxlength: 30, default: null },
          salesWhatsappDigits: { type: String, trim: true, maxlength: 20, default: null },
          salesContactEnabled: { type: Boolean, default: true },
          technicalSupportName: { type: String, trim: true, maxlength: 100, default: null },
          technicalSupportPhone: { type: String, trim: true, maxlength: 30, default: null },
          technicalSupportEmail: { type: String, trim: true, lowercase: true, maxlength: 120, default: null },
          technicalSupportWhatsapp: { type: String, trim: true, maxlength: 30, default: null },
          technicalSupportWhatsappDigits: { type: String, trim: true, maxlength: 20, default: null },
          technicalSupportEnabled: { type: Boolean, default: true },
          workingHours: { type: String, trim: true, maxlength: 200, default: null },
          workingHoursAr: { type: String, trim: true, maxlength: 200, default: null },
          availabilityMessage: { type: String, trim: true, maxlength: 300, default: null },
          availabilityMessageAr: { type: String, trim: true, maxlength: 300, default: null },
          websiteUrl: { type: String, trim: true, maxlength: 200, default: null },
          websiteUrlEnabled: { type: Boolean, default: true },
          supportUrl: { type: String, trim: true, maxlength: 200, default: null },
          supportUrlEnabled: { type: Boolean, default: true },
          welcomeMessage: { type: String, trim: true, maxlength: 500, default: null },
          welcomeMessageAr: { type: String, trim: true, maxlength: 500, default: null },
          showOnSignInPage: { type: Boolean, default: true },
        },
        { _id: false },
      ),
      default: () => ({}),
    },

    // Owner Progressive Onboarding State (scope = "tenant")
    onboarding: {
      type: new mongoose.Schema(
        {
          welcomeSeenAt: { type: Date, default: null },
          dismissedAt: { type: Date, default: null },
          completedAt: { type: Date, default: null },
          skippedSteps: { type: [String], default: [] },
        },
        { _id: false },
      ),
      default: () => ({}),
    },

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
