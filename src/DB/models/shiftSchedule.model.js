import mongoose from "mongoose";

const shiftScheduleSchema = new mongoose.Schema(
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
    name: { type: String, required: true, trim: true, maxlength: 120 },
    daysOfWeek: {
      type: [Number],
      required: true,
      validate: {
        validator: (arr) =>
          Array.isArray(arr) &&
          arr.length > 0 &&
          arr.every((d) => Number.isInteger(d) && d >= 0 && d <= 6),
        message: "daysOfWeek must contain integers between 0 (Sun) and 6 (Sat)",
      },
    },
    startTime: {
      type: String,
      required: true,
      match: /^([01]\d|2[0-3]):[0-5]\d$/,
    },
    endTime: {
      type: String,
      required: true,
      match: /^([01]\d|2[0-3]):[0-5]\d$/,
    },
    isOvernight: { type: Boolean, default: false },
    assignedEmployeeIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "users",
      },
    ],
    graceMinutesOverride: {
      type: Number,
      min: 0,
      max: 240,
      default: null,
    },
    effectiveFrom: { type: Date, default: null },
    effectiveTo: { type: Date, default: null },
    allowOverlapOverride: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    notes: { type: String, trim: true, maxlength: 1000, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "users", required: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users", default: null },
  },
  {
    collection: "shift_schedules",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

shiftScheduleSchema.index({ ownerId: 1, branchId: 1, isActive: 1 });
shiftScheduleSchema.index({ ownerId: 1, assignedEmployeeIds: 1, isActive: 1 });

export const ShiftScheduleModel =
  mongoose.models.shift_schedules ||
  mongoose.model("shift_schedules", shiftScheduleSchema);
