import mongoose from "mongoose";
import {
  CashDirectionEnum,
  CashTransactionTypeEnum,
  PaymentMethodEnum,
} from "../../common/enum/index.js";
import { immutableModel } from "./immutable.js";

const cashTransactionSchema = new mongoose.Schema(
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
    type: {
      type: String,
      enum: Object.values(CashTransactionTypeEnum),
      required: true,
    },
    direction: {
      type: String,
      enum: Object.values(CashDirectionEnum),
      required: true,
    },
    paymentMethod: {
      type: String,
      enum: [PaymentMethodEnum.CASH],
      default: PaymentMethodEnum.CASH,
      required: true,
      immutable: true,
    },
    amountMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isInteger,
    },
    referenceType: String,
    referenceId: mongoose.Schema.Types.ObjectId,
    description: { type: String, trim: true, maxlength: 500 },
    performedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
  },
  {
    collection: "cash_transactions",
    timestamps: { createdAt: true, updatedAt: false },
    strict: true,
  },
);

cashTransactionSchema.index({ shiftId: 1, createdAt: 1 });
cashTransactionSchema.index({ ownerId: 1, branchId: 1, createdAt: -1 });
immutableModel(cashTransactionSchema);

export const CashTransactionModel =
  mongoose.models.cash_transactions ||
  mongoose.model("cash_transactions", cashTransactionSchema);
