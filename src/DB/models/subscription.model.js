import mongoose from "mongoose";
import { SubscriptionStatusEnum } from "../../common/enum/index.js";

const planSnapshotSchema = new mongoose.Schema(
  {
    name: String,
    code: String,
    priceMinor: Number,
    currency: String,
    durationDays: Number,
    maxBranches: Number,
    maxStaff: Number,
    monthlyOcrQuota: Number,
    monthlyPrescriptionAiQuota: { type: Number, default: 150 },
    monthlyWhatsappQuota: Number,
    features: {
      ocr: { type: Boolean, default: true },
      whatsapp: { type: Boolean, default: true },
      multiBranchAnalytics: { type: Boolean, default: true },
      inventoryForecasting: { type: Boolean, default: true },
      aiPrescriptionScanner: { type: Boolean, default: false },
      medicineProfitabilityAnalytics: { type: Boolean, default: false },
      aiPharmacyAssistant: { type: Boolean, default: false },
    },
  },
  { _id: false },
);

const subscriptionSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    planId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "subscription_plans",
      required: true,
    },
    planSnapshot: { type: planSnapshotSchema, required: true },
    status: {
      type: String,
      enum: Object.values(SubscriptionStatusEnum),
      default: SubscriptionStatusEnum.ACTIVE,
      required: true,
    },
    startsAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    graceEndsAt: { type: Date, required: true },
    suspendedReason: { type: String, trim: true, maxlength: 500 },
    notifiedExpiringAt: Date,
    sentReminderIntervals: {
      type: [
        new mongoose.Schema(
          {
            intervalDays: { type: Number, required: true },
            forExpiresAt: { type: Date, required: true },
            sentAt: { type: Date, required: true },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    ocrUsedThisMonth: { type: Number, default: 0, min: 0 },
    prescriptionAiUsedThisMonth: { type: Number, default: 0, min: 0 },
    whatsappUsedThisMonth: { type: Number, default: 0, min: 0 },
    quotaPeriodKey: { type: String }, // YYYY-MM
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
  },
  {
    collection: "subscriptions",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

subscriptionSchema.index({ ownerId: 1, createdAt: -1 });
subscriptionSchema.index({ ownerId: 1, status: 1 });
subscriptionSchema.index({ status: 1, expiresAt: 1 });

export const SubscriptionModel =
  mongoose.models.subscriptions ||
  mongoose.model("subscriptions", subscriptionSchema);
