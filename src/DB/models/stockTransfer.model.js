import mongoose from "mongoose";
import { TransferStatusEnum } from "../../common/enum/index.js";

const transferAllocationSchema = new mongoose.Schema(
  {
    batchId: { type: mongoose.Schema.Types.ObjectId, ref: "stock_batches" },
    batchNumber: { type: String, trim: true },
    expiryDate: { type: Date },
    quantity: { type: Number, min: 1, validate: Number.isInteger },
    unitCostMinor: { type: Number, min: 0, validate: Number.isInteger },
  },
  { _id: false },
);

const transferItemSchema = new mongoose.Schema(
  {
    medicineId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "medicines",
      required: true,
    },
    medicineNameSnapshot: { type: String, required: true, trim: true },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isInteger,
    },
    batchAllocations: { type: [transferAllocationSchema], default: [] },
  },
  { _id: true },
);

const stockTransferSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    transferNumber: {
      type: String,
      required: true,
      trim: true,
      immutable: true,
    },
    sourceBranchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "pharmacies",
      required: true,
      immutable: true,
    },
    destinationBranchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "pharmacies",
      required: true,
      immutable: true,
    },
    items: { type: [transferItemSchema], required: true },
    status: {
      type: String,
      enum: Object.values(TransferStatusEnum),
      default: TransferStatusEnum.REQUESTED,
      required: true,
    },
    reason: { type: String, trim: true, maxlength: 500, default: null },
    requestedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    approvedAt: { type: Date, default: null },
    completedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    completedAt: { type: Date, default: null },
    rejectedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    rejectedAt: { type: Date, default: null },
    rejectReason: { type: String, trim: true, maxlength: 500, default: null },
    idempotencyKey: { type: String, trim: true, default: null },
  },
  {
    collection: "stock_transfers",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

stockTransferSchema.index({ ownerId: 1, transferNumber: 1 }, { unique: true });
stockTransferSchema.index({ ownerId: 1, status: 1, createdAt: -1 });
stockTransferSchema.index({ ownerId: 1, destinationBranchId: 1, status: 1 });
stockTransferSchema.index(
  { ownerId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
  },
);

export const StockTransferModel =
  mongoose.models.stock_transfers ||
  mongoose.model("stock_transfers", stockTransferSchema);
