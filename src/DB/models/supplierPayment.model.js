import mongoose from "mongoose";
import { PaymentMethodEnum } from "../../common/enum/index.js";

const supplierPaymentSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    supplierId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "suppliers",
      required: true,
      immutable: true,
    },
    branchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "pharmacies",
      default: null,
    },
    shiftId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "shifts",
      default: null,
    },
    paymentNumber: { type: String, required: true, trim: true },
    amountMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isInteger,
    },
    paymentMethod: {
      type: String,
      enum: Object.values(PaymentMethodEnum),
      default: PaymentMethodEnum.CASH,
      required: true,
    },
    referenceNumber: { type: String, trim: true, maxlength: 100, default: null },
    paidFromDrawer: { type: Boolean, default: false },
    receiptFileId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "files",
      default: null,
    },
    notes: { type: String, trim: true, maxlength: 1000, default: null },
    paidAt: { type: Date, default: Date.now, required: true },
    status: {
      type: String,
      enum: ["active", "reversed"],
      default: "active",
      required: true,
    },
    recordedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    reversedAt: { type: Date, default: null },
    reversedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    reverseReason: { type: String, trim: true, maxlength: 500, default: null },
    idempotencyKey: { type: String, default: null },
  },
  {
    collection: "supplier_payments",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

supplierPaymentSchema.index({ ownerId: 1, paymentNumber: 1 }, { unique: true });
supplierPaymentSchema.index({ ownerId: 1, supplierId: 1, paidAt: -1 });
supplierPaymentSchema.index(
  { recordedBy: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
  },
);

export const SupplierPaymentModel =
  mongoose.models.supplier_payments ||
  mongoose.model("supplier_payments", supplierPaymentSchema);
