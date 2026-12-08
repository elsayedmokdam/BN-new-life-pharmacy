import mongoose from "mongoose";
import {
  DeductionTreatmentEnum,
  EmployeeAdjustmentStatusEnum,
  EmployeeAdjustmentTypeEnum,
} from "../../common/enum/index.js";

const employeeAdjustmentSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    employeeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    branchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "pharmacies",
      default: null,
    },
    type: {
      type: String,
      enum: Object.values(EmployeeAdjustmentTypeEnum),
      required: true,
    },
    deductionTreatment: {
      type: String,
      enum: [...Object.values(DeductionTreatmentEnum), null],
      default: null,
    },
    amountMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isInteger,
    },
    reason: { type: String, required: true, trim: true, maxlength: 1000 },
    effectiveDate: { type: Date, default: Date.now, required: true },
    status: {
      type: String,
      enum: Object.values(EmployeeAdjustmentStatusEnum),
      default: EmployeeAdjustmentStatusEnum.PENDING_APPROVAL,
      required: true,
    },
    requestedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    decidedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    decidedAt: { type: Date, default: null },
    decisionReason: { type: String, trim: true, maxlength: 500, default: null },
    linkedExpenseId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "expenses",
      default: null,
    },
    linkedPayrollPaymentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "employee_payroll_payments",
      default: null,
    },
    reversedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    reversedAt: { type: Date, default: null },
    reverseReason: { type: String, trim: true, maxlength: 500, default: null },
    idempotencyKey: { type: String, default: null },
  },
  {
    collection: "employee_adjustments",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

employeeAdjustmentSchema.index({ ownerId: 1, status: 1, createdAt: -1 });
employeeAdjustmentSchema.index({ ownerId: 1, status: 1, linkedPayrollPaymentId: 1 });
employeeAdjustmentSchema.index({ ownerId: 1, employeeId: 1, effectiveDate: -1 });
employeeAdjustmentSchema.index(
  { linkedExpenseId: 1 },
  {
    unique: true,
    partialFilterExpression: { linkedExpenseId: { $type: "objectId" } },
  },
);
employeeAdjustmentSchema.index(
  { requestedBy: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
  },
);

export const EmployeeAdjustmentModel =
  mongoose.models.employee_adjustments ||
  mongoose.model("employee_adjustments", employeeAdjustmentSchema);
