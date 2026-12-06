import mongoose from "mongoose";
import { StockAdjustmentTypeEnum } from "../../common/enum/index.js";
import { immutableModel } from "./immutable.js";

const stockAdjustmentSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    branchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "pharmacies",
      required: true,
    },
    medicineId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "medicines",
      required: true,
    },
    batchId: { type: mongoose.Schema.Types.ObjectId, ref: "stock_batches" },
    adjustmentType: {
      type: String,
      enum: Object.values(StockAdjustmentTypeEnum),
      required: true,
    },
    quantityDelta: { type: Number, required: true, validate: Number.isInteger },
    unitCostMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    // Positive minor value when adjustment causes an inventory loss (negative/damaged/expired/missing)
    totalCostImpactMinor: {
      type: Number,
      default: 0,
      validate: Number.isInteger,
    },
    reason: { type: String, required: true, trim: true, maxlength: 1000 },
    reasonCategory: {
      type: String,
      enum: ["damaged", "expired", "missing", "physical_correction", "other"],
      default: undefined,
    },
    notes: { type: String, trim: true, maxlength: 1000 },
    unitType: {
      type: String,
      enum: ["pack", "strip", "base"],
      default: "base",
    },
    inputQuantity: { type: Number, min: 1, validate: Number.isInteger },
    affectedBatches: {
      type: [
        {
          _id: false,
          batchId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "stock_batches",
            required: true,
          },
          batchNumber: { type: String, trim: true },
          expiryDate: { type: Date },
          quantity: { type: Number, required: true, min: 1 },
          unitCostMinor: { type: Number, default: 0, min: 0 },
          totalCostMinor: { type: Number, default: 0, min: 0 },
        },
      ],
      default: undefined,
    },
    idempotencyKey: { type: String, trim: true, maxlength: 120 },
    performedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
  },
  {
    collection: "stock_adjustments",
    timestamps: { createdAt: true, updatedAt: false },
    strict: true,
  },
);

stockAdjustmentSchema.index({ ownerId: 1, branchId: 1, createdAt: -1 });
stockAdjustmentSchema.index({ ownerId: 1, adjustmentType: 1, createdAt: -1 });
stockAdjustmentSchema.index(
  { ownerId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
  },
);
immutableModel(stockAdjustmentSchema);

export const StockAdjustmentModel =
  mongoose.models.stock_adjustments ||
  mongoose.model("stock_adjustments", stockAdjustmentSchema);
