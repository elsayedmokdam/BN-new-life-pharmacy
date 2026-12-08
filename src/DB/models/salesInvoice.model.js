import mongoose from "mongoose";
import {
  CustomerTypeEnum,
  DeliveryCollectionStatusEnum,
  DeliveryPersonTypeEnum,
  DeliveryStatusEnum,
  PaymentMethodEnum,
  SaleInvoiceTypeEnum,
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
    invoiceType: {
      type: String,
      enum: Object.values(SaleInvoiceTypeEnum),
      default: SaleInvoiceTypeEnum.IMMEDIATE,
      required: true,
    },
    deliveryStatus: {
      type: String,
      enum: [...Object.values(DeliveryStatusEnum), null],
      default: null,
    },
    collectionStatus: {
      type: String,
      enum: [...Object.values(DeliveryCollectionStatusEnum), null],
      default: null,
    },
    stockDeducted: { type: Boolean, default: true },
    stockDeductedAt: { type: Date, default: null },
    hasOutOfStockItems: { type: Boolean, default: false },
    outOfStockApprovedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    outOfStockConfirmedAt: { type: Date, default: null },
    dispatchedAt: { type: Date, default: null },
    dispatchedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    returnedValueMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    settledUnpaidDebtMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    deliveryAssigneeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "delivery_personnel",
      default: null,
    },
    deliveryAssigneeSnapshot: {
      type: new mongoose.Schema(
        {
          deliveryPersonId: { type: mongoose.Schema.Types.ObjectId, default: null },
          type: {
            type: String,
            enum: Object.values(DeliveryPersonTypeEnum),
          },
          fullName: { type: String, trim: true, maxlength: 120 },
          phone: { type: String, trim: true, maxlength: 25 },
          companyName: { type: String, trim: true, maxlength: 140, default: null },
          vehicleType: { type: String, trim: true, maxlength: 60, default: null },
          plateNumber: { type: String, trim: true, maxlength: 40, default: null },
          employeeId: { type: mongoose.Schema.Types.ObjectId, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    deliveryAddress: { type: String, trim: true, maxlength: 400, default: null },
    deliveryPhone: { type: String, trim: true, maxlength: 25, default: null },
    deliveryFeeMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    deliveryNotes: { type: String, trim: true, maxlength: 1000, default: null },
    deliveryTimeline: {
      type: [
        new mongoose.Schema(
          {
            status: { type: String, required: true },
            at: { type: Date, default: Date.now, required: true },
            by: { type: mongoose.Schema.Types.ObjectId, ref: "users", default: null },
            note: { type: String, trim: true, maxlength: 500, default: null },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    deliverySettledAt: { type: Date, default: null },
    deliveryCancelledAt: { type: Date, default: null },
    deliveryCancelReason: { type: String, trim: true, maxlength: 1000, default: null },
    deliveryShortfallAttribution: {
      type: String,
      enum: ["customer_unpaid", "rider_shortage", null],
      default: null,
    },
    deliveryRiderShortageMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    notes: { type: String, trim: true, maxlength: 1000 },
    prescriptionScanId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "prescription_scans",
      default: null,
    },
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
salesInvoiceSchema.index({ ownerId: 1, invoiceType: 1, deliveryStatus: 1, soldAt: -1 });
salesInvoiceSchema.index({ ownerId: 1, invoiceType: 1, collectionStatus: 1, soldAt: -1 });
salesInvoiceSchema.index({ ownerId: 1, invoiceType: 1, branchId: 1, collectionStatus: 1, soldAt: -1 });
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
