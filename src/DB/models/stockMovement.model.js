import mongoose from "mongoose";
import { StockMovementTypeEnum } from "../../common/enum/index.js";
import { immutableModel } from "./immutable.js";

const stockMovementSchema = new mongoose.Schema(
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
    type: {
      type: String,
      enum: Object.values(StockMovementTypeEnum),
      required: true,
    },
    quantityDelta: { type: Number, required: true, validate: Number.isInteger },
    unitCostMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    totalCostMinor: { type: Number, default: 0, validate: Number.isInteger },
    balanceBefore: { type: Number, required: true, validate: Number.isInteger },
    balanceAfter: { type: Number, required: true, validate: Number.isInteger },
    referenceType: String,
    referenceId: mongoose.Schema.Types.ObjectId,
    reason: { type: String, trim: true, maxlength: 1000 },
    performedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
  },
  {
    collection: "stock_movements",
    timestamps: { createdAt: true, updatedAt: false },
    strict: true,
  },
);

stockMovementSchema.index({ ownerId: 1, branchId: 1, createdAt: -1 });
stockMovementSchema.index({ medicineId: 1, branchId: 1, createdAt: -1 });
stockMovementSchema.index({ referenceType: 1, referenceId: 1 });
immutableModel(stockMovementSchema);

export const StockMovementModel =
  mongoose.models.stock_movements ||
  mongoose.model("stock_movements", stockMovementSchema);
