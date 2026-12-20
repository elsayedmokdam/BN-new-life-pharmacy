import mongoose from "mongoose";
import { SubscriptionPlanStatusEnum } from "../../common/enum/index.js";
import { CURRENCY } from "../../config.js";

const featuresSchema = new mongoose.Schema(
  {
    ocr: { type: Boolean, default: true },
    whatsapp: { type: Boolean, default: true },
    multiBranchAnalytics: { type: Boolean, default: true },
    inventoryForecasting: { type: Boolean, default: true },
    aiPrescriptionScanner: { type: Boolean, default: false },
    medicineProfitabilityAnalytics: { type: Boolean, default: false },
    aiPharmacyAssistant: { type: Boolean, default: false },
  },
  { _id: false },
);

const subscriptionPlanSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    nameAr: {
      type: String,
      trim: true,
      maxlength: 100,
    },
    code: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
      maxlength: 40,
    },
    description: { type: String, trim: true, maxlength: 500 },
    descriptionAr: { type: String, trim: true, maxlength: 500 },
    targetCustomer: { type: String, trim: true, maxlength: 200 },
    targetCustomerAr: { type: String, trim: true, maxlength: 200 },
    priceMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    annualPriceMinor: {
      type: Number,
      min: 0,
      default: null,
      validate: {
        validator: (v) => v === null || v === undefined || Number.isInteger(v),
        message: "annualPriceMinor must be an integer",
      },
    },
    annualDurationDays: {
      type: Number,
      default: 365,
      min: 1,
      validate: Number.isInteger,
    },
    setupFeeMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    currency: { type: String, default: CURRENCY, trim: true, uppercase: true },
    durationDays: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isInteger,
    },
    maxBranches: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isInteger,
    },
    maxStaff: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isInteger,
    },
    monthlyOcrQuota: {
      type: Number,
      default: 100,
      min: 0,
      validate: Number.isInteger,
    },
    monthlyPrescriptionAiQuota: {
      type: Number,
      default: 150,
      min: 0,
      validate: Number.isInteger,
    },
    monthlyWhatsappQuota: {
      type: Number,
      default: 200,
      min: 0,
      validate: Number.isInteger,
    },
    features: { type: featuresSchema, default: () => ({}) },
    isPublic: {
      type: Boolean,
      default: true,
    },
    displayOrder: {
      type: Number,
      default: 0,
      validate: Number.isInteger,
    },
    isRecommended: {
      type: Boolean,
      default: false,
    },
    supportLevel: {
      type: String,
      enum: ["standard", "priority", "dedicated"],
      default: "standard",
    },
    highlights: {
      type: [{ type: String, trim: true, maxlength: 160 }],
      default: [],
    },
    highlightsAr: {
      type: [{ type: String, trim: true, maxlength: 160 }],
      default: [],
    },
    limitations: {
      type: [{ type: String, trim: true, maxlength: 200 }],
      default: [],
    },
    limitationsAr: {
      type: [{ type: String, trim: true, maxlength: 200 }],
      default: [],
    },
    status: {
      type: String,
      enum: Object.values(SubscriptionPlanStatusEnum),
      default: SubscriptionPlanStatusEnum.ACTIVE,
      required: true,
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
  },
  {
    collection: "subscription_plans",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

subscriptionPlanSchema.index({ status: 1 });
subscriptionPlanSchema.index({
  status: 1,
  isPublic: 1,
  displayOrder: 1,
  priceMinor: 1,
});

export const SubscriptionPlanModel =
  mongoose.models.subscription_plans ||
  mongoose.model("subscription_plans", subscriptionPlanSchema);
