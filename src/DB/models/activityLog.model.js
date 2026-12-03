import mongoose from "mongoose";
import { ActivityActionEnum } from "../../common/enum/index.js";
import { immutableModel } from "./immutable.js";

const activityLogSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: "users", default: null },
    branchId: { type: mongoose.Schema.Types.ObjectId, ref: "pharmacies", default: null },
    action: {
      type: String,
      enum: Object.values(ActivityActionEnum),
      required: true,
    },
    entityType: String,
    entityId: mongoose.Schema.Types.ObjectId,
    oldValues: mongoose.Schema.Types.Mixed,
    newValues: mongoose.Schema.Types.Mixed,
    reason: String,
    ipAddress: String,
    userAgent: String,
  },
  {
    collection: "audit_logs",
    timestamps: { createdAt: true, updatedAt: false },
    strict: true,
  },
);

activityLogSchema.index({ createdAt: -1 });
activityLogSchema.index({ ownerId: 1, createdAt: -1 });
activityLogSchema.index({ ownerId: 1, branchId: 1, createdAt: -1 });
activityLogSchema.index({ userId: 1, createdAt: -1 });
activityLogSchema.index({ entityType: 1, entityId: 1, createdAt: -1 });
activityLogSchema.index({ action: 1, createdAt: -1 });
immutableModel(activityLogSchema);

export const ActivityLogModel =
  mongoose.models.audit_logs || mongoose.model("audit_logs", activityLogSchema);
