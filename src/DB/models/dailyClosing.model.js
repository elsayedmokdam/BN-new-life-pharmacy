import mongoose from "mongoose";
import {
  DailyClosingStatusEnum,
  DiscrepancyStatusEnum,
} from "../../common/enum/index.js";

const dailyClosingSchema = new mongoose.Schema(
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
    closingNumber: {
      type: String,
      required: true,
      trim: true,
      immutable: true,
    },
    businessDate: {
      type: String,
      required: true,
      trim: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    status: {
      type: String,
      enum: Object.values(DailyClosingStatusEnum),
      default: DailyClosingStatusEnum.CLOSED,
      required: true,
    },
    openingCashMinor: { type: Number, default: 0, validate: Number.isInteger },

    // Sales received by method
    cashSalesMinor: { type: Number, default: 0, validate: Number.isInteger },
    walletSalesMinor: { type: Number, default: 0, validate: Number.isInteger },
    bankTransferSalesMinor: { type: Number, default: 0, validate: Number.isInteger },
    visaSalesMinor: { type: Number, default: 0, validate: Number.isInteger },
    mixedSalesCount: { type: Number, default: 0, validate: Number.isInteger },
    mixedSalesTotalMinor: { type: Number, default: 0, validate: Number.isInteger },

    // Customer debt collections by method
    cashCollectionsMinor: { type: Number, default: 0, validate: Number.isInteger },
    walletCollectionsMinor: { type: Number, default: 0, validate: Number.isInteger },
    bankTransferCollectionsMinor: {
      type: Number,
      default: 0,
      validate: Number.isInteger,
    },
    visaCollectionsMinor: { type: Number, default: 0, validate: Number.isInteger },

    // Refunds by method
    cashRefundsMinor: { type: Number, default: 0, validate: Number.isInteger },
    walletRefundsMinor: { type: Number, default: 0, validate: Number.isInteger },
    bankTransferRefundsMinor: {
      type: Number,
      default: 0,
      validate: Number.isInteger,
    },
    visaRefundsMinor: { type: Number, default: 0, validate: Number.isInteger },

    // Net per method (sales + collections - refunds)
    netCashMinor: { type: Number, default: 0, validate: Number.isInteger },
    netWalletMinor: { type: Number, default: 0, validate: Number.isInteger },
    netBankTransferMinor: { type: Number, default: 0, validate: Number.isInteger },
    netVisaMinor: { type: Number, default: 0, validate: Number.isInteger },

    // Revenue & customer receivables (unpaid is NOT counted as received revenue)
    totalSalesInvoicedMinor: { type: Number, default: 0, validate: Number.isInteger },
    totalReceivedSalesMinor: { type: Number, default: 0, validate: Number.isInteger },
    totalCollectionsMinor: { type: Number, default: 0, validate: Number.isInteger },
    totalRefundsMinor: { type: Number, default: 0, validate: Number.isInteger },
    netDailyRevenueMinor: { type: Number, default: 0, validate: Number.isInteger },
    unpaidTransferredToCustomerMinor: {
      type: Number,
      default: 0,
      validate: Number.isInteger,
    },
    customerCreditAppliedMinor: {
      type: Number,
      default: 0,
      validate: Number.isInteger,
    },

    // Physical cash drawer reconciliation (CASH ONLY — never includes wallet/bank/visa)
    cashExpensesMinor: { type: Number, default: 0, validate: Number.isInteger },
    cashDepositsMinor: { type: Number, default: 0, validate: Number.isInteger },
    cashWithdrawalsMinor: { type: Number, default: 0, validate: Number.isInteger },
    expectedCashMinor: { type: Number, required: true, validate: Number.isInteger },
    actualCashMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    differenceMinor: { type: Number, required: true, validate: Number.isInteger },
    discrepancyStatus: {
      type: String,
      enum: Object.values(DiscrepancyStatusEnum),
      required: true,
    },

    notes: { type: String, trim: true, maxlength: 1000, default: null },
    closedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    closedAt: { type: Date, default: Date.now, required: true },
    reopenedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    reopenedAt: { type: Date, default: null },
    reopenReason: { type: String, trim: true, maxlength: 500, default: null },
    idempotencyKey: { type: String, default: null },
  },
  {
    collection: "daily_closings",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

dailyClosingSchema.index({ ownerId: 1, closingNumber: 1 }, { unique: true });
dailyClosingSchema.index({ ownerId: 1, branchId: 1, businessDate: -1 });
dailyClosingSchema.index(
  { ownerId: 1, branchId: 1, businessDate: 1 },
  {
    unique: true,
    partialFilterExpression: { status: DailyClosingStatusEnum.CLOSED },
  },
);
dailyClosingSchema.index(
  { closedBy: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
  },
);

export const DailyClosingModel =
  mongoose.models.daily_closings ||
  mongoose.model("daily_closings", dailyClosingSchema);
