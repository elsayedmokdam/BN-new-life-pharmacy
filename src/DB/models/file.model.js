import mongoose from "mongoose";
import { FileCategoryEnum } from "../../common/enum/index.js";

const fileSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    category: {
      type: String,
      enum: Object.values(FileCategoryEnum),
      required: true,
    },
    storedName: { type: String, required: true, unique: true },
    subDir: { type: String, required: true },
    originalName: { type: String, maxlength: 200 },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true },
    checksumSha256: { type: String, required: true },
    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
  },
  {
    collection: "files",
    timestamps: { createdAt: true, updatedAt: false },
    strict: true,
  },
);

fileSchema.index({ ownerId: 1, category: 1, createdAt: -1 });

export const FileModel =
  mongoose.models.files || mongoose.model("files", fileSchema);
