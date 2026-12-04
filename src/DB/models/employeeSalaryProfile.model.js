import mongoose from "mongoose";
import { SalaryFrequencyEnum } from "../../common/enum/index.js";

const employeeSalaryProfileSchema = new mongoose.Schema(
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
    baseSalaryMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    salaryFrequency: {
      type: String,
      enum: Object.values(SalaryFrequencyEnum),
      default: SalaryFrequencyEnum.MONTHLY,
      required: true,
    },
    effectiveFrom: { type: Date, required: true, default: Date.now },
    effectiveTo: { type: Date, default: null },
    isCurrent: { type: Boolean, default: true, required: true },
    notes: { type: String, trim: true, maxlength: 1000, default: null },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
  },
  {
    collection: "employee_salary_profiles",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

employeeSalaryProfileSchema.index(
  { ownerId: 1, employeeId: 1 },
  {
    unique: true,
    partialFilterExpression: { isCurrent: true },
  },
);
employeeSalaryProfileSchema.index({ ownerId: 1, employeeId: 1, effectiveFrom: -1 });

export const EmployeeSalaryProfileModel =
  mongoose.models.employee_salary_profiles ||
  mongoose.model("employee_salary_profiles", employeeSalaryProfileSchema);
