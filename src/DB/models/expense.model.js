import mongoose from "mongoose";
import {
  ExpenseGroupEnum,
  ExpenseSourceTypeEnum,
  PaymentMethodEnum,
} from "../../common/enum/index.js";

const expenseSchema = new mongoose.Schema(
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
    },
    categoryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "expense_categories",
      required: true,
    },
    shiftId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "shifts",
      default: null,
    },
    paidFromDrawer: { type: Boolean, default: false },
    paymentMethod: {
      type: String,
      enum: Object.values(PaymentMethodEnum),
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
    expenseDate: { type: Date, required: true },
    description: { type: String, required: true, trim: true, maxlength: 1000 },
    otherDescription: { type: String, trim: true, maxlength: 1000, default: "" },
    expenseGroup: {
      type: String,
      enum: Object.values(ExpenseGroupEnum),
      default: ExpenseGroupEnum.OPERATING,
      required: true,
    },
    sourceType: {
      type: String,
      enum: Object.values(ExpenseSourceTypeEnum),
      default: ExpenseSourceTypeEnum.MANUAL,
      required: true,
    },
    sourceId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    receiptFileId: { type: mongoose.Schema.Types.ObjectId, ref: "files" },
    status: {
      type: String,
      enum: ["active", "voided"],
      default: "active",
      required: true,
    },
    voidReason: { type: String, trim: true, maxlength: 500 },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
  },
  {
    collection: "expenses",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

expenseSchema.index({ ownerId: 1, branchId: 1, expenseDate: -1 });
expenseSchema.index({ ownerId: 1, categoryId: 1, expenseDate: -1 });
expenseSchema.index({ shiftId: 1 });
expenseSchema.index(
  { ownerId: 1, sourceType: 1, sourceId: 1 },
  {
    unique: true,
    partialFilterExpression: { sourceId: { $type: "objectId" } },
  },
);

export const ExpenseModel =
  mongoose.models.expenses || mongoose.model("expenses", expenseSchema);
