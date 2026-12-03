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
