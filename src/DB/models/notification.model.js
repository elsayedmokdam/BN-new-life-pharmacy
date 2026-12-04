import mongoose from "mongoose";
import { NotificationTypeEnum } from "../../common/enum/index.js";

const notificationSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    branchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "pharmacies",
      default: null,
    },
    type: {
      type: String,
      enum: Object.values(NotificationTypeEnum),
      required: true,
    },
    title: { type: String, required: true, maxlength: 200 },
    titleAr: { type: String, maxlength: 200 },
    message: { type: String, required: true, maxlength: 1000 },
    messageAr: { type: String, maxlength: 1000 },
    severity: {
      type: String,
      enum: ["info", "warning", "critical"],
      default: "info",
    },
    isRead: { type: Boolean, default: false },
    alertKey: { type: String, trim: true, maxlength: 160, default: null },
    status: {
      type: String,
      enum: ["active", "resolved"],
      default: "active",
    },
    resolvedAt: { type: Date, default: null },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    actionUrl: { type: String, trim: true, maxlength: 300, default: null },
    entityType: String,
    entityId: mongoose.Schema.Types.ObjectId,
  },
  {
    collection: "notifications",
    timestamps: { createdAt: true, updatedAt: true },
    strict: true,
  },
);

notificationSchema.index({ userId: 1, isRead: 1, createdAt: -1 });
notificationSchema.index({ ownerId: 1, status: 1, createdAt: -1 });
notificationSchema.index(
  { ownerId: 1, alertKey: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: "active",
      alertKey: { $type: "string" },
    },
  },
);
notificationSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 60 * 60 * 24 * 180 },
);

export const NotificationModel =
  mongoose.models.notifications ||
  mongoose.model("notifications", notificationSchema);
