import mongoose from "mongoose";
import { AttendanceStatusEnum } from "../../common/enum/index.js";

const shiftAttendanceSchema = new mongoose.Schema(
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
    scheduleId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "shift_schedules",
      required: true,
    },
    employeeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    businessDate: {
      type: String,
      required: true,
      match: /^\d{4}-\d{2}-\d{2}$/,
    },
    scheduleNameSnapshot: { type: String, trim: true, maxlength: 120 },
    scheduledStartAt: { type: Date, required: true },
    scheduledEndAt: { type: Date, required: true },
    graceMinutes: {
      type: Number,
      default: 15,
      min: 0,
      max: 240,
      validate: Number.isInteger,
    },
    status: {
      type: String,
      enum: Object.values(AttendanceStatusEnum),
      default: AttendanceStatusEnum.NOT_STARTED,
      required: true,
    },
    linkedShiftId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "shifts",
      default: null,
    },
    actualOpenedAt: { type: Date, default: null },
    delayMinutes: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    lateNotifiedAt: { type: Date, default: null },
    excusedReason: { type: String, trim: true, maxlength: 500, default: null },
    excusedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
  },
  {
    collection: "shift_attendance",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

shiftAttendanceSchema.index(
  { ownerId: 1, scheduleId: 1, employeeId: 1, businessDate: 1 },
  { unique: true },
);
shiftAttendanceSchema.index({ ownerId: 1, businessDate: -1, branchId: 1 });
shiftAttendanceSchema.index({ ownerId: 1, status: 1, scheduledStartAt: 1 });
shiftAttendanceSchema.index({ ownerId: 1, employeeId: 1, businessDate: -1 });

export const ShiftAttendanceModel =
  mongoose.models.shift_attendance ||
  mongoose.model("shift_attendance", shiftAttendanceSchema);
