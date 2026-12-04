import mongoose from "mongoose";
import { DiscrepancyStatusEnum } from "../../common/enum/index.js";
import { immutableModel } from "./immutable.js";

const shiftHandoverSchema = new mongoose.Schema(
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
      unique: true,
    },
    employeeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    openingCashMinor: { type: Number, required: true, validate: Number.isInteger },
    cashSalesTotalMinor: { type: Number, default: 0, validate: Number.isInteger },
    cashCollectionsTotalMinor: { type: Number, default: 0, validate: Number.isInteger },
    cashRefundsTotalMinor: { type: Number, default: 0, validate: Number.isInteger },
    cashExpensesTotalMinor: { type: Number, default: 0, validate: Number.isInteger },
    cashDepositsTotalMinor: { type: Number, default: 0, validate: Number.isInteger },
    cashWithdrawalsTotalMinor: { type: Number, default: 0, validate: Number.isInteger },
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
    notes: { type: String, trim: true, maxlength: 1000 },
    handedOverAt: { type: Date, default: Date.now, required: true },
    idempotencyKey: { type: String },
  },
  {
    collection: "shift_handovers",
    timestamps: { createdAt: true, updatedAt: false },
    strict: true,
  },
);

shiftHandoverSchema.index({ ownerId: 1, branchId: 1, handedOverAt: -1 });
shiftHandoverSchema.index({ ownerId: 1, discrepancyStatus: 1, handedOverAt: -1 });
shiftHandoverSchema.index(
  { employeeId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
  },
);
immutableModel(shiftHandoverSchema);

export const ShiftHandoverModel =
  mongoose.models.shift_handovers ||
  mongoose.model("shift_handovers", shiftHandoverSchema);
