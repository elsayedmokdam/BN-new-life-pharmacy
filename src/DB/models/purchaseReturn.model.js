import mongoose from "mongoose";
import { PurchaseReturnStatusEnum } from "../../common/enum/index.js";

const purchaseReturnItemSchema = new mongoose.Schema(
  {
    purchaseInvoiceItemId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "purchase_invoice_items",
      required: true,
    },
    medicineId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "medicines",
      required: true,
    },
    medicineNameSnapshot: { type: String, required: true },
    batchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "stock_batches",
      required: true,
    },
    batchNumber: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1, validate: Number.isInteger },
    unitCostMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    lineTotalMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
  },
  { _id: true },
);

const purchaseReturnSchema = new mongoose.Schema(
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
    supplierId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "suppliers",
      required: true,
      immutable: true,
    },
    purchaseInvoiceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "purchase_invoices",
      required: true,
      immutable: true,
    },
    returnNumber: { type: String, required: true, trim: true },
    status: {
      type: String,
      enum: Object.values(PurchaseReturnStatusEnum),
      default: PurchaseReturnStatusEnum.PENDING_APPROVAL,
      required: true,
    },
    items: { type: [purchaseReturnItemSchema], required: true },
    totalAmountMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    reason: { type: String, required: true, trim: true, maxlength: 1000 },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
    approvedAt: Date,
    rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
    rejectedAt: Date,
    rejectReason: { type: String, trim: true, maxlength: 1000 },
    supplierCreditId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "supplier_credits",
    },
    idempotencyKey: { type: String },
  },
  {
    collection: "purchase_returns",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

purchaseReturnSchema.index({ ownerId: 1, returnNumber: 1 }, { unique: true });
purchaseReturnSchema.index({ ownerId: 1, branchId: 1, createdAt: -1 });
purchaseReturnSchema.index({ purchaseInvoiceId: 1 });
purchaseReturnSchema.index(
  { createdBy: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
  },
);

export const PurchaseReturnModel =
  mongoose.models.purchase_returns ||
  mongoose.model("purchase_returns", purchaseReturnSchema);
