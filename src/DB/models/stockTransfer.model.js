import mongoose from "mongoose";
import {
  MedicineRankEnum,
  TransferDiscrepancyResolutionEnum,
  TransferStatusEnum,
} from "../../common/enum/index.js";

const transferAllocationSchema = new mongoose.Schema(
  {
    batchId: { type: mongoose.Schema.Types.ObjectId, ref: "stock_batches" },
    batchNumber: { type: String, trim: true },
    expiryDate: { type: Date },
    quantity: { type: Number, min: 1, validate: Number.isInteger },
    receivedQuantity: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    unitCostMinor: { type: Number, min: 0, validate: Number.isInteger },
    effectiveUnitCostMinor: { type: Number, min: 0, validate: Number.isInteger },
    unitPurchasePriceMinor: { type: Number, min: 0, validate: Number.isInteger },
    supplierId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "suppliers",
      default: null,
    },
    purchaseInvoiceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "purchase_invoices",
      default: null,
    },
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
    unitType: {
      type: String,
      enum: ["pack", "strip", "base"],
      default: "base",
    },
    inputQuantity: { type: Number, min: 1, validate: Number.isInteger },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isInteger,
    },
    dispatchedQuantity: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    receivedQuantity: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    discrepancyQuantity: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    batchAllocations: { type: [transferAllocationSchema], default: [] },
  },
  { _id: true },
);

const transferDiscrepancySchema = new mongoose.Schema(
  {
    medicineId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "medicines",
      required: true,
    },
    medicineNameSnapshot: { type: String, required: true, trim: true },
    expectedQuantity: { type: Number, required: true, min: 0 },
    receivedQuantity: { type: Number, required: true, min: 0 },
    missingQuantity: { type: Number, default: 0, min: 0 },
    damagedQuantity: { type: Number, default: 0, min: 0 },
    reason: { type: String, required: true, trim: true, maxlength: 500 },
    status: {
      type: String,
      enum: ["open", "resolved"],
      default: "open",
      required: true,
    },
    resolutionType: {
      type: String,
      enum: [...Object.values(TransferDiscrepancyResolutionEnum), null],
      default: null,
    },
    resolutionNotes: { type: String, trim: true, maxlength: 500, default: null },
    reportedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
    reportedAt: { type: Date, default: Date.now },
    resolvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    resolvedAt: { type: Date, default: null },
  },
  { _id: true },
);

const transferReceiptSchema = new mongoose.Schema(
  {
    idempotencyKey: { type: String, trim: true, default: null },
    receivedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
    receivedAt: { type: Date, default: Date.now },
    notes: { type: String, trim: true, maxlength: 500, default: null },
    items: {
      type: [
        {
          _id: false,
          medicineId: { type: mongoose.Schema.Types.ObjectId, ref: "medicines" },
          receivedQuantity: { type: Number, min: 0 },
          damagedQuantity: { type: Number, default: 0, min: 0 },
          missingQuantity: { type: Number, default: 0, min: 0 },
        },
      ],
      default: [],
    },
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
    referenceCode: { type: String, trim: true, maxlength: 80, default: null },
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
    notes: { type: String, trim: true, maxlength: 1000, default: null },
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
    dispatchedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    dispatchedAt: { type: Date, default: null },
    receivedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    receivedAt: { type: Date, default: null },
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
    cancelledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, trim: true, maxlength: 500, default: null },
    discrepancies: { type: [transferDiscrepancySchema], default: [] },
    receiveReceipts: { type: [transferReceiptSchema], default: [] },
    idempotencyKey: { type: String, trim: true, default: null },
    dispatchIdempotencyKey: { type: String, trim: true, default: null },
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
stockTransferSchema.index({ ownerId: 1, sourceBranchId: 1, status: 1 });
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
