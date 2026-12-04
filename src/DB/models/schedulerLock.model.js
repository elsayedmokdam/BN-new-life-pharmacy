import mongoose from "mongoose";

const schedulerLockSchema = new mongoose.Schema(
  {
    jobKey: { type: String, required: true, unique: true, trim: true, maxlength: 80 },
    lockedBy: { type: String, required: true, trim: true, maxlength: 120 },
    lockedUntil: { type: Date, required: true },
    lastRunAt: { type: Date, default: null },
  },
  {
    collection: "scheduler_locks",
    timestamps: true,
    strict: true,
  },
);

export const SchedulerLockModel =
  mongoose.models.scheduler_locks ||
  mongoose.model("scheduler_locks", schedulerLockSchema);
