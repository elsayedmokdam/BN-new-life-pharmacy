import mongoose from "mongoose";
import {
  AnnouncementPriorityEnum,
  AnnouncementStatusEnum,
  AnnouncementTargetScopeEnum,
  AnnouncementTypeEnum,
} from "../../common/enum/index.js";

const platformAnnouncementSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 200 },
    titleAr: { type: String, trim: true, maxlength: 200, default: null },
    body: { type: String, required: true, trim: true, maxlength: 3000 },
    bodyAr: { type: String, trim: true, maxlength: 3000, default: null },
    type: {
      type: String,
      enum: Object.values(AnnouncementTypeEnum),
      default: AnnouncementTypeEnum.PLATFORM_UPDATE,
      required: true,
    },
    priority: {
      type: String,
      enum: Object.values(AnnouncementPriorityEnum),
      default: AnnouncementPriorityEnum.INFO,
      required: true,
    },
    targetScope: {
      type: String,
      enum: Object.values(AnnouncementTargetScopeEnum),
      default: AnnouncementTargetScopeEnum.ALL,
      required: true,
    },
    targetPlanIds: [
      { type: mongoose.Schema.Types.ObjectId, ref: "subscription_plans" },
    ],
    targetOwnerIds: [
      { type: mongoose.Schema.Types.ObjectId, ref: "users" },
    ],
    actionUrl: { type: String, trim: true, maxlength: 240, default: null },
    actionLabel: { type: String, trim: true, maxlength: 80, default: null },
    actionLabelAr: { type: String, trim: true, maxlength: 80, default: null },
    publishAt: { type: Date, default: Date.now, required: true },
    expiresAt: { type: Date, default: null },
    status: {
      type: String,
      enum: Object.values(AnnouncementStatusEnum),
      default: AnnouncementStatusEnum.PUBLISHED,
      required: true,
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "users", required: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users", default: null },
  },
  {
    collection: "platform_announcements",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

platformAnnouncementSchema.index({ status: 1, publishAt: 1, expiresAt: 1 });
platformAnnouncementSchema.index({ targetScope: 1, status: 1 });

export const PlatformAnnouncementModel =
  mongoose.models.platform_announcements ||
  mongoose.model("platform_announcements", platformAnnouncementSchema);
