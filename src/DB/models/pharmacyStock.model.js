import mongoose from "mongoose";
import { MedicineRankEnum, StockStatusEnum } from "../../common/enum/index.js";

const pharmacyStockSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    branchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "pharmacies",
      required: true,
      immutable: true,
    },
    medicineId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "medicines",
      required: true,
      immutable: true,
    },
    availableQuantity: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    weightedAvgCostMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    sellingPriceMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    stripSellingPriceMinor: {
      type: Number,
      default: null,
      min: 0,
      validate: (v) => v === null || v === undefined || Number.isInteger(v),
    },
    nearestExpiryDate: { type: Date, default: null },
    lastSoldAt: { type: Date, default: null },
    minStockThreshold: {
      type: Number,
      default: 10,
      min: 0,
      validate: Number.isInteger,
    },
    suggestedReorderQty: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    stockStatus: {
      type: String,
      enum: Object.values(StockStatusEnum),
      default: StockStatusEnum.OUT_OF_STOCK,
      required: true,
    },
    /** Quantity-weighted supplier discount % (bps) & rank across currently active non-expired batches (Owner-only). */
    activeWeightedDiscountPctBps: {
      type: Number,
      default: null,
      validate: (v) => v == null || Number.isInteger(v),
    },
    activeDiscountRank: {
      type: String,
      enum: [...Object.values(MedicineRankEnum), null],
      default: null,
    },
  },
  {
    collection: "pharmacy_stock",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

pharmacyStockSchema.index({ branchId: 1, medicineId: 1 }, { unique: true });
pharmacyStockSchema.index({ ownerId: 1, medicineId: 1 });
pharmacyStockSchema.index({ ownerId: 1, branchId: 1, stockStatus: 1 });
pharmacyStockSchema.index({ ownerId: 1, branchId: 1, activeDiscountRank: 1 });
pharmacyStockSchema.index({ ownerId: 1, lastSoldAt: 1 });

export const PharmacyStockModel =
  mongoose.models.pharmacy_stock ||
  mongoose.model("pharmacy_stock", pharmacyStockSchema);
