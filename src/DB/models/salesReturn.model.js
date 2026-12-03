import mongoose from "mongoose";
import {
  PaymentMethodEnum,
  SalePaymentSummaryEnum,
} from "../../common/enum/index.js";
import { immutableModel } from "./immutable.js";

const refundPaymentLineSchema = new mongoose.Schema(
  {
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
  },
  { _id: false },
);

const salesReturnSchema = new mongoose.Schema(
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
      required: true,
    },
    salesInvoiceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "sales_invoices",
      required: true,
    },
    returnNumber: { type: String, required: true, trim: true },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "customers",
      default: null,
    },
    paymentMethod: {
      type: String,
      enum: Object.values(SalePaymentSummaryEnum),
      default: SalePaymentSummaryEnum.CASH,
      required: true,
      immutable: true,
    },
    refundPayments: {
      type: [refundPaymentLineSchema],
      default: [],
    },
    customerCreditMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    refundMethodOverridden: { type: Boolean, default: false },
    refundOverrideReason: { type: String, trim: true, maxlength: 500, default: null },
    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    totalRefundMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    restockedCogsMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    lossCogsMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    reason: { type: String, required: true, trim: true, maxlength: 1000 },
    processedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    idempotencyKey: { type: String },
    returnedAt: { type: Date, default: Date.now, required: true },
  },
  {
    collection: "sales_returns",
    timestamps: { createdAt: true, updatedAt: false },
    strict: true,
  },
);

salesReturnSchema.index({ ownerId: 1, returnNumber: 1 }, { unique: true });
salesReturnSchema.index({ salesInvoiceId: 1 });
salesReturnSchema.index({ ownerId: 1, branchId: 1, returnedAt: -1 });
salesReturnSchema.index(
  { processedBy: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
  },
);
immutableModel(salesReturnSchema);

export const SalesReturnModel =
  mongoose.models.sales_returns ||
  mongoose.model("sales_returns", salesReturnSchema);
