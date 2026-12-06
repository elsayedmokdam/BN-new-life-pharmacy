import mongoose from "mongoose";
import {
  FeedbackCategoryEnum,
  FeedbackStatusEnum,
} from "../../common/enum/index.js";

const feedbackInternalNoteSchema = new mongoose.Schema(
  {
    note: { type: String, required: true, trim: true, maxlength: 1500 },
    authorId: { type: mongoose.Schema.Types.ObjectId, ref: "users", required: true },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true },
);

const platformFeedbackSchema = new mongoose.Schema(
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
    submittedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    pharmacyNameSnapshot: { type: String, trim: true },
    ownerNameSnapshot: { type: String, trim: true },
    category: {
      type: String,
      enum: Object.values(FeedbackCategoryEnum),
      default: FeedbackCategoryEnum.FEATURE_REQUEST,
      required: true,
    },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, required: true, trim: true, maxlength: 3000 },
    moduleArea: { type: String, trim: true, maxlength: 80, default: null },
    status: {
      type: String,
      enum: Object.values(FeedbackStatusEnum),
      default: FeedbackStatusEnum.UNDER_REVIEW,
      required: true,
    },
    internalNotes: { type: [feedbackInternalNoteSchema], default: [] },
    adminResponse: { type: String, trim: true, maxlength: 1500, default: null },
    respondedAt: { type: Date, default: null },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users", default: null },
  },
  {
    collection: "platform_feedback",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

platformFeedbackSchema.index({ ownerId: 1, createdAt: -1 });
platformFeedbackSchema.index({ status: 1, category: 1, createdAt: -1 });

export const PlatformFeedbackModel =
  mongoose.models.platform_feedback ||
  mongoose.model("platform_feedback", platformFeedbackSchema);
