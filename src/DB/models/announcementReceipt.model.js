import mongoose from "mongoose";

const announcementReceiptSchema = new mongoose.Schema(
  {
    announcementId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "platform_announcements",
      required: true,
    },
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
    readAt: { type: Date, default: null },
    dismissedAt: { type: Date, default: null },
  },
  {
    collection: "announcement_receipts",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

announcementReceiptSchema.index(
  { announcementId: 1, userId: 1 },
  { unique: true },
);
announcementReceiptSchema.index({ userId: 1, dismissedAt: 1 });

export const AnnouncementReceiptModel =
  mongoose.models.announcement_receipts ||
  mongoose.model("announcement_receipts", announcementReceiptSchema);
