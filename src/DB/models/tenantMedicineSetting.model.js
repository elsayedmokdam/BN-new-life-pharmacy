import mongoose from "mongoose";

const tenantMedicineSettingSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    medicineId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "medicines",
      required: true,
      immutable: true,
    },
    sellingPriceMinor: {
      type: Number,
      min: 0,
      validate: (v) => v === undefined || Number.isInteger(v),
    },
    stripSellingPriceMinor: {
      type: Number,
      default: null,
      min: 0,
      validate: (v) => v === undefined || v === null || Number.isInteger(v),
    },
    defaultPurchasePriceMinor: {
      type: Number,
      min: 0,
      validate: (v) => v === undefined || Number.isInteger(v),
    },
    minStockThreshold: {
      type: Number,
      min: 0,
      validate: (v) => v === undefined || Number.isInteger(v),
    },
    suggestedReorderQty: {
      type: Number,
      min: 0,
      validate: (v) => v === undefined || Number.isInteger(v),
    },
    forecasting: {
      type: new mongoose.Schema(
        {
          analysisPeriodDays: {
            type: Number,
            default: null,
            min: 30,
            max: 180,
            validate: (v) => v === null || v === undefined || Number.isInteger(v),
          },
          leadTimeDays: {
            type: Number,
            default: null,
            min: 0,
            max: 180,
            validate: (v) => v === null || v === undefined || Number.isInteger(v),
          },
          safetyStockDays: {
            type: Number,
            default: null,
            min: 0,
            max: 180,
            validate: (v) => v === null || v === undefined || Number.isInteger(v),
          },
          desiredCoverageDays: {
            type: Number,
            default: null,
            min: 7,
            max: 365,
            validate: (v) => v === null || v === undefined || Number.isInteger(v),
          },
          alertsEnabled: {
            type: Boolean,
            default: true,
          },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
  },
  {
    collection: "tenant_medicine_settings",
    timestamps: true,
    strict: true,
  },
);

tenantMedicineSettingSchema.index(
  { ownerId: 1, medicineId: 1 },
  { unique: true },
);

export const TenantMedicineSettingModel =
  mongoose.models.tenant_medicine_settings ||
  mongoose.model("tenant_medicine_settings", tenantMedicineSettingSchema);
