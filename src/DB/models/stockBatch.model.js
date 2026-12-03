import mongoose from "mongoose";
import { BatchStatusEnum } from "../../common/enum/index.js";

const stockBatchSchema = new mongoose.Schema(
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
    supplierId: { type: mongoose.Schema.Types.ObjectId, ref: "suppliers" },
    purchaseInvoiceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "purchase_invoices",
    },
    batchNumber: { type: String, required: true, trim: true, maxlength: 80 },
    unitPurchasePriceMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    effectiveUnitCostMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    originalQuantity: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    bonusQuantity: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    remainingQuantity: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    expiryDate: { type: Date, required: true },
    status: {
      type: String,
      enum: Object.values(BatchStatusEnum),
      default: BatchStatusEnum.ACTIVE,
      required: true,
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
  },
  {
    collection: "stock_batches",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

// FEFO allocation index
stockBatchSchema.index({ branchId: 1, medicineId: 1, expiryDate: 1 });
stockBatchSchema.index({ ownerId: 1, expiryDate: 1, remainingQuantity: 1 });
stockBatchSchema.index({ purchaseInvoiceId: 1 });

export const StockBatchModel =
  mongoose.models.stock_batches ||
  mongoose.model("stock_batches", stockBatchSchema);
