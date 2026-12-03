import mongoose from "mongoose";
import { OcrJobStatusEnum } from "../../common/enum/index.js";

const ocrJobSchema = new mongoose.Schema(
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
    fileId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "files",
      required: true,
    },
    provider: { type: String, required: true },
    status: {
      type: String,
      enum: Object.values(OcrJobStatusEnum),
      default: OcrJobStatusEnum.PROCESSING,
      required: true,
    },
    extractedHeader: { type: mongoose.Schema.Types.Mixed },
    extractedItems: { type: [mongoose.Schema.Types.Mixed], default: [] },
    overallConfidence: { type: Number, min: 0, max: 1 },
    warnings: { type: [String], default: [] },
    rawResponse: { type: mongoose.Schema.Types.Mixed, select: false },
    errorMessage: String,
    purchaseInvoiceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "purchase_invoices",
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    completedAt: Date,
  },
  {
    collection: "ocr_jobs",
    timestamps: true,
    strict: true,
  },
);

ocrJobSchema.index({ ownerId: 1, branchId: 1, createdAt: -1 });
ocrJobSchema.index({ status: 1 });

export const OcrJobModel =
  mongoose.models.ocr_jobs || mongoose.model("ocr_jobs", ocrJobSchema);
