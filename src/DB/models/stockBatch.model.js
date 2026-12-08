import mongoose from "mongoose";
import { BatchStatusEnum, MedicineRankEnum } from "../../common/enum/index.js";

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
    sourceTransferId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "stock_transfers",
      default: null,
    },
    sourceBatchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "stock_batches",
      default: null,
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
    /** Immutable snapshot of validated pack selling price, effective supplier discount %, and rank at batch receipt. */
    sellingPriceSnapshotMinor: {
      type: Number,
      default: null,
      min: 0,
      validate: (v) => v == null || Number.isInteger(v),
    },
    purchaseDiscountPctBps: {
      type: Number,
      default: null,
      validate: (v) => v == null || Number.isInteger(v),
    },
    purchaseDiscountRank: {
      type: String,
      enum: [...Object.values(MedicineRankEnum), null],
      default: null,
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

// FEFO allocation indexes
stockBatchSchema.index({ ownerId: 1, branchId: 1, medicineId: 1, status: 1, expiryDate: 1 });
stockBatchSchema.index({ branchId: 1, medicineId: 1, expiryDate: 1 });
stockBatchSchema.index({ ownerId: 1, expiryDate: 1, remainingQuantity: 1 });
stockBatchSchema.index({ ownerId: 1, status: 1, remainingQuantity: 1, purchaseDiscountRank: 1 });
stockBatchSchema.index({ ownerId: 1, createdAt: -1 });
stockBatchSchema.index({ purchaseInvoiceId: 1 });

export const StockBatchModel =
  mongoose.models.stock_batches ||
  mongoose.model("stock_batches", stockBatchSchema);
