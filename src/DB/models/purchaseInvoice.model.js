import mongoose from "mongoose";
import {
  PurchaseSourceEnum,
  PurchaseStatusEnum,
} from "../../common/enum/index.js";

const purchaseInvoiceSchema = new mongoose.Schema(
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
    },
    invoiceNumber: { type: String, required: true, trim: true },
    supplierInvoiceNumber: { type: String, trim: true, maxlength: 100 },
    invoiceDate: { type: Date, required: true },
    dueDate: { type: Date },
    status: {
      type: String,
      enum: Object.values(PurchaseStatusEnum),
      default: PurchaseStatusEnum.DRAFT,
      required: true,
    },
    source: {
      type: String,
      enum: Object.values(PurchaseSourceEnum),
      default: PurchaseSourceEnum.MANUAL,
      required: true,
    },
    ocrJobId: { type: mongoose.Schema.Types.ObjectId, ref: "ocr_jobs" },
    invoiceFileId: { type: mongoose.Schema.Types.ObjectId, ref: "files" },

    subtotalMinor: { type: Number, default: 0, validate: Number.isInteger },
    discountMinor: { type: Number, default: 0, validate: Number.isInteger },
    invoiceDiscountMinor: { type: Number, default: 0, min: 0, validate: Number.isInteger },
    taxMinor: { type: Number, default: 0, min: 0, validate: Number.isInteger },
    totalMinor: { type: Number, default: 0, validate: Number.isInteger },
    statedTotalMinor: { type: Number, validate: (v) => v == null || Number.isInteger(v) },
    totalDiscrepancyMinor: { type: Number, default: 0, validate: Number.isInteger },

    notes: { type: String, trim: true, maxlength: 2000 },
    idempotencyKey: { type: String },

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
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
    cancelledAt: Date,
    cancelReason: { type: String, trim: true, maxlength: 1000 },
  },
  {
    collection: "purchase_invoices",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

purchaseInvoiceSchema.index({ ownerId: 1, invoiceNumber: 1 }, { unique: true });
purchaseInvoiceSchema.index({ ownerId: 1, branchId: 1, invoiceDate: -1 });
purchaseInvoiceSchema.index({ ownerId: 1, supplierId: 1, invoiceDate: -1 });
purchaseInvoiceSchema.index({ ownerId: 1, status: 1, createdAt: -1 });
purchaseInvoiceSchema.index(
  { createdBy: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
  },
);

export const PurchaseInvoiceModel =
  mongoose.models.purchase_invoices ||
  mongoose.model("purchase_invoices", purchaseInvoiceSchema);
