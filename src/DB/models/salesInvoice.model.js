import mongoose from "mongoose";
import {
  CustomerTypeEnum,
  PaymentMethodEnum,
  SalePaymentStatusEnum,
  SalePaymentSummaryEnum,
  SaleStatusEnum,
} from "../../common/enum/index.js";

const invoicePaymentLineSchema = new mongoose.Schema(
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
    referenceNumber: { type: String, trim: true, maxlength: 100, default: null },
  },
  { _id: false },
);

const salesInvoiceSchema = new mongoose.Schema(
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
    shiftId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "shifts",
      required: true,
      immutable: true,
    },
    invoiceNumber: { type: String, required: true, trim: true },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "customers",
      default: null,
    },
    customerSnapshot: {
      type: new mongoose.Schema(
        {
          phone: { type: String, trim: true, maxlength: 25 },
          normalizedPhone: { type: String, trim: true, maxlength: 25 },
          name: { type: String, trim: true, maxlength: 120 },
          customerType: {
            type: String,
            enum: Object.values(CustomerTypeEnum),
            default: CustomerTypeEnum.INDIVIDUAL,
          },
          address: { type: String, trim: true, maxlength: 300 },
        },
        { _id: false },
      ),
      default: null,
    },
    paymentMethod: {
      type: String,
      enum: Object.values(SalePaymentSummaryEnum),
      default: SalePaymentSummaryEnum.CASH,
      required: true,
      immutable: true,
    },
    payments: {
      type: [invoicePaymentLineSchema],
      default: [],
    },
    paymentStatus: {
      type: String,
      enum: Object.values(SalePaymentStatusEnum),
      default: SalePaymentStatusEnum.PAID,
    },
    paidMinor: { type: Number, default: 0, min: 0, validate: Number.isInteger },
    creditAppliedMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    unpaidMinor: { type: Number, default: 0, min: 0, validate: Number.isInteger },
    overpaymentCreditMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    subtotalMinor: { type: Number, required: true, min: 0, validate: Number.isInteger },
    discountMinor: { type: Number, default: 0, min: 0, validate: Number.isInteger },
    invoiceDiscountType: {
      type: String,
      enum: ["percent", "amount"],
      default: "amount",
    },
    invoiceDiscountValue: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    invoiceDiscountAmountMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    discountReason: { type: String, trim: true, maxlength: 300, default: null },
    discountApprovedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    totalMinor: { type: Number, required: true, min: 0, validate: Number.isInteger },
    cashReceivedMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    changeReturnedMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    // Owner-only financial fields (NEVER serialized to Staff)
    totalCogsMinor: { type: Number, required: true, min: 0, validate: Number.isInteger },
    grossProfitMinor: { type: Number, required: true, validate: Number.isInteger },

    status: {
      type: String,
      enum: Object.values(SaleStatusEnum),
      default: SaleStatusEnum.COMPLETED,
      required: true,
    },
    notes: { type: String, trim: true, maxlength: 1000 },
    idempotencyKey: { type: String },
    cashierId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    soldAt: { type: Date, default: Date.now, required: true },
  },
  {
    collection: "sales_invoices",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

salesInvoiceSchema.index({ ownerId: 1, invoiceNumber: 1 }, { unique: true });
salesInvoiceSchema.index({ ownerId: 1, customerId: 1, soldAt: -1 });
salesInvoiceSchema.index({
  ownerId: 1,
  "customerSnapshot.normalizedPhone": 1,
  soldAt: -1,
});
salesInvoiceSchema.index({ ownerId: 1, branchId: 1, soldAt: -1 });
salesInvoiceSchema.index({ ownerId: 1, cashierId: 1, soldAt: -1 });
salesInvoiceSchema.index({ shiftId: 1, soldAt: -1 });
salesInvoiceSchema.index(
  { cashierId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
  },
);

export const SalesInvoiceModel =
  mongoose.models.sales_invoices ||
  mongoose.model("sales_invoices", salesInvoiceSchema);
