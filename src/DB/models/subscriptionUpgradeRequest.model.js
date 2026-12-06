import mongoose from "mongoose";
import {
  ACTIVE_UPGRADE_REQUEST_STATUSES,
  PreferredContactMethodEnum,
  UpgradeRequestStatusEnum,
} from "../../common/enum/index.js";

const planMiniSnapshotSchema = new mongoose.Schema(
  {
    planId: { type: mongoose.Schema.Types.ObjectId, ref: "subscription_plans", default: null },
    name: { type: String, trim: true },
    code: { type: String, trim: true },
    priceMinor: { type: Number, default: 0 },
    currency: { type: String, default: "EGP" },
    durationDays: { type: Number, default: 30 },
  },
  { _id: false },
);

const internalNoteSchema = new mongoose.Schema(
  {
    note: { type: String, required: true, trim: true, maxlength: 1500 },
    authorId: { type: mongoose.Schema.Types.ObjectId, ref: "users", required: true },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true },
);

const statusHistorySchema = new mongoose.Schema(
  {
    fromStatus: { type: String, default: null },
    toStatus: {
      type: String,
      enum: Object.values(UpgradeRequestStatusEnum),
      required: true,
    },
    changedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users", required: true },
    note: { type: String, trim: true, maxlength: 500, default: null },
    changedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const subscriptionUpgradeRequestSchema = new mongoose.Schema(
  {
    referenceNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      immutable: true,
    },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    requestedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    ownerSnapshot: {
      type: new mongoose.Schema(
        {
          fullName: { type: String, trim: true },
          email: { type: String, trim: true },
          phone: { type: String, trim: true, default: null },
          pharmacyName: { type: String, trim: true },
          branchCount: { type: Number, default: 0 },
        },
        { _id: false },
      ),
      required: true,
    },
    currentSubscriptionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "subscriptions",
      default: null,
    },
    currentPlanSnapshot: { type: planMiniSnapshotSchema, default: null },
    requestedPlanId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "subscription_plans",
      required: true,
    },
    requestedPlanSnapshot: { type: planMiniSnapshotSchema, required: true },
    requestedDurationDays: {
      type: Number,
      min: 1,
      max: 1095,
      validate: (v) => v === null || v === undefined || Number.isInteger(v),
      default: null,
    },
    preferredContactMethod: {
      type: String,
      enum: Object.values(PreferredContactMethodEnum),
      required: true,
    },
    preferredContactValue: { type: String, trim: true, maxlength: 140, default: null },
    preferredContactTime: { type: String, trim: true, maxlength: 160, default: null },
    ownerMessage: { type: String, trim: true, maxlength: 1500, default: null },
    status: {
      type: String,
      enum: Object.values(UpgradeRequestStatusEnum),
      default: UpgradeRequestStatusEnum.PENDING,
      required: true,
    },
    assignedAdminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    internalNotes: { type: [internalNoteSchema], default: [] },
    ownerVisibleNote: { type: String, trim: true, maxlength: 1000, default: null },
    linkedSubscriptionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "subscriptions",
      default: null,
    },
    statusHistory: { type: [statusHistorySchema], default: [] },
    resolvedAt: { type: Date, default: null },
  },
  {
    collection: "subscription_upgrade_requests",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

// Concurrency-safe enforcement: at most ONE active upgrade request per Owner across ALL plans
subscriptionUpgradeRequestSchema.index(
  { ownerId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: { $in: ACTIVE_UPGRADE_REQUEST_STATUSES },
    },
    name: "uniq_active_upgrade_request_per_owner",
  },
);
subscriptionUpgradeRequestSchema.index({ ownerId: 1, createdAt: -1 });
subscriptionUpgradeRequestSchema.index({ status: 1, createdAt: -1 });
subscriptionUpgradeRequestSchema.index({ requestedPlanId: 1, status: 1 });
subscriptionUpgradeRequestSchema.index({ assignedAdminId: 1, status: 1 });

export const SubscriptionUpgradeRequestModel =
  mongoose.models.subscription_upgrade_requests ||
  mongoose.model(
    "subscription_upgrade_requests",
    subscriptionUpgradeRequestSchema,
  );
