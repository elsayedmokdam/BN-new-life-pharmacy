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
    code: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
      maxlength: 40,
    },
    description: { type: String, trim: true, maxlength: 500 },
    priceMinor: {
      type: Number,
      required: true,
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

export const SubscriptionPlanModel =
  mongoose.models.subscription_plans ||
  mongoose.model("subscription_plans", subscriptionPlanSchema);
