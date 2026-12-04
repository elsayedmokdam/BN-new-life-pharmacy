import mongoose from "mongoose";
import { PaymentMethodEnum } from "../../common/enum/index.js";
import { immutableModel } from "./immutable.js";

const employeePayrollPaymentSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    employeeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    branchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "pharmacies",
      default: null,
    },
    shiftId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "shifts",
      default: null,
    },
    paymentNumber: { type: String, required: true, trim: true },
    periodLabel: { type: String, trim: true, maxlength: 40, default: null },
    baseSalaryComponentMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    bonusesComponentMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    deductionsOffsetMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    netPaidMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    paymentMethod: {
      type: String,
      enum: Object.values(PaymentMethodEnum),
      default: PaymentMethodEnum.CASH,
      required: true,
    },
    paidFromDrawer: { type: Boolean, default: false },
    referenceNumber: { type: String, trim: true, maxlength: 100, default: null },
    notes: { type: String, trim: true, maxlength: 1000, default: null },
    linkedAdjustmentIds: [
      { type: mongoose.Schema.Types.ObjectId, ref: "employee_adjustments" },
    ],
    linkedExpenseId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "expenses",
      default: null,
    },
    paidAt: { type: Date, default: Date.now, required: true },
    recordedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    idempotencyKey: { type: String, default: null },
  },
  {
    collection: "employee_payroll_payments",
    timestamps: { createdAt: true, updatedAt: false },
    strict: true,
    strictQuery: true,
  },
);

employeePayrollPaymentSchema.index(
  { ownerId: 1, paymentNumber: 1 },
  { unique: true },
);
employeePayrollPaymentSchema.index({ ownerId: 1, employeeId: 1, paidAt: -1 });
employeePayrollPaymentSchema.index(
  { recordedBy: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
  },
);

immutableModel(employeePayrollPaymentSchema);

export const EmployeePayrollPaymentModel =
  mongoose.models.employee_payroll_payments ||
  mongoose.model("employee_payroll_payments", employeePayrollPaymentSchema);
