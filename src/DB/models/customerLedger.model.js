import mongoose from "mongoose";
import {
  CustomerLedgerTypeEnum,
  PaymentMethodEnum,
} from "../../common/enum/index.js";
import { immutableModel } from "./immutable.js";

const customerLedgerSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    branchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "pharmacies",
      default: null,
    },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "customers",
      required: true,
    },
    entryType: {
      type: String,
      enum: Object.values(CustomerLedgerTypeEnum),
      required: true,
    },
    // Signed minor units: positive (+) increases customer credit / reduces debt; negative (-) increases debt / consumes credit
    deltaMinor: {
      type: Number,
      required: true,
      validate: Number.isInteger,
    },
    previousBalanceMinor: {
      type: Number,
      required: true,
      validate: Number.isInteger,
    },
    newBalanceMinor: {
      type: Number,
      required: true,
      validate: Number.isInteger,
    },
    paymentMethod: {
      type: String,
      enum: [...Object.values(PaymentMethodEnum), null],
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
    salePaymentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "sale_payments",
      default: null,
    },
    description: { type: String, trim: true, maxlength: 500, default: "" },
    reason: { type: String, trim: true, maxlength: 500, default: null },
    performedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    idempotencyKey: { type: String, default: null },
  },
  {
    collection: "customer_ledger_entries",
    timestamps: { createdAt: true, updatedAt: false },
    strict: true,
    strictQuery: true,
  },
);

customerLedgerSchema.index({ ownerId: 1, customerId: 1, createdAt: -1 });
customerLedgerSchema.index({ ownerId: 1, branchId: 1, createdAt: -1 });
customerLedgerSchema.index(
  { performedBy: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
  },
);
immutableModel(customerLedgerSchema);

export const CustomerLedgerModel =
  mongoose.models.customer_ledger_entries ||
  mongoose.model("customer_ledger_entries", customerLedgerSchema);
