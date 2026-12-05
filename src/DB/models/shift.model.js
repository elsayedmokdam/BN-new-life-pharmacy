import mongoose from "mongoose";
import { ShiftStatusEnum } from "../../common/enum/index.js";

const shiftSchema = new mongoose.Schema(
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
    employeeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    status: {
      type: String,
      enum: Object.values(ShiftStatusEnum),
      default: ShiftStatusEnum.OPEN,
      required: true,
    },
    openingCashMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    openedAt: { type: Date, default: Date.now, required: true },
    closedAt: Date,

    // Running cash totals updated atomically inside ACID transactions (NEVER exposed to Staff)
    cashSalesTotalMinor: { type: Number, default: 0, validate: Number.isInteger },
    cashCollectionsTotalMinor: { type: Number, default: 0, validate: Number.isInteger },
    cashRefundsTotalMinor: { type: Number, default: 0, validate: Number.isInteger },
    cashExpensesTotalMinor: { type: Number, default: 0, validate: Number.isInteger },
    cashDepositsTotalMinor: { type: Number, default: 0, validate: Number.isInteger },
    cashWithdrawalsTotalMinor: { type: Number, default: 0, validate: Number.isInteger },
    // Non-cash running totals tracked separately (NEVER included in physical drawer cash)
    walletSalesTotalMinor: { type: Number, default: 0, validate: Number.isInteger },
    bankTransferSalesTotalMinor: { type: Number, default: 0, validate: Number.isInteger },
    visaSalesTotalMinor: { type: Number, default: 0, validate: Number.isInteger },
    walletCollectionsTotalMinor: { type: Number, default: 0, validate: Number.isInteger },
    bankTransferCollectionsTotalMinor: { type: Number, default: 0, validate: Number.isInteger },
    visaCollectionsTotalMinor: { type: Number, default: 0, validate: Number.isInteger },
    salesCount: { type: Number, default: 0, validate: Number.isInteger },
    returnsCount: { type: Number, default: 0, validate: Number.isInteger },
  },
  {
    collection: "shifts",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

// UD-03 approved policy: at most ONE open shift per branch at a time
shiftSchema.index(
  { branchId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: ShiftStatusEnum.OPEN },
  },
);
shiftSchema.index({ ownerId: 1, branchId: 1, openedAt: -1 });
shiftSchema.index({ employeeId: 1, status: 1 });

export const ShiftModel =
  mongoose.models.shifts || mongoose.model("shifts", shiftSchema);
