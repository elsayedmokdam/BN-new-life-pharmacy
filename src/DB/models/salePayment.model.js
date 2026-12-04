import mongoose from "mongoose";
import {
  PaymentMethodEnum,
  SalePaymentKindEnum,
} from "../../common/enum/index.js";
import { immutableModel } from "./immutable.js";

const salePaymentSchema = new mongoose.Schema(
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
    shiftId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "shifts",
      default: null,
    },
    salesInvoiceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "sales_invoices",
      default: null,
    },
    salesReturnId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "sales_returns",
      default: null,
    },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "customers",
      default: null,
    },
    kind: {
      type: String,
      enum: Object.values(SalePaymentKindEnum),
      required: true,
    },
    direction: {
      type: String,
      enum: ["in", "out"],
      required: true,
    },
    paymentMethod: {
      type: String,
      enum: Object.values(PaymentMethodEnum),
      required: true,
    },
    amountMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isInteger,
    },
    referenceNumber: { type: String, trim: true, maxlength: 100, default: null },
    notes: { type: String, trim: true, maxlength: 500, default: null },
    recordedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    recordedAt: { type: Date, default: Date.now, required: true },
    idempotencyKey: { type: String, default: null },
  },
  {
    collection: "sale_payments",
    timestamps: { createdAt: true, updatedAt: false },
    strict: true,
    strictQuery: true,
  },
);

salePaymentSchema.index({ ownerId: 1, branchId: 1, recordedAt: -1 });
salePaymentSchema.index({ salesInvoiceId: 1 });
salePaymentSchema.index({ salesReturnId: 1 });
salePaymentSchema.index({ customerId: 1, recordedAt: -1 });
salePaymentSchema.index({ shiftId: 1, paymentMethod: 1 });
salePaymentSchema.index(
  { recordedBy: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
  },
);
immutableModel(salePaymentSchema);

export const SalePaymentModel =
  mongoose.models.sale_payments ||
  mongoose.model("sale_payments", salePaymentSchema);
