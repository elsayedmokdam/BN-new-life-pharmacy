import mongoose from "mongoose";
import {
  BarcodeFormatEnum,
  BarcodeSourceEnum,
  BarcodeTypeEnum,
} from "../../common/enum/index.js";

const medicineBarcodeSchema = new mongoose.Schema(
  {
    medicineId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "medicines",
      required: true,
    },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    barcode: {
      type: String,
      required: true,
      trim: true,
      maxlength: 64,
    },
    format: {
      type: String,
      enum: Object.values(BarcodeFormatEnum),
      default: BarcodeFormatEnum.CODE128,
    },
    barcodeType: {
      type: String,
      enum: Object.values(BarcodeTypeEnum),
      default: BarcodeTypeEnum.PACKAGE,
    },
    packageUnit: {
      type: String,
      trim: true,
      maxlength: 40,
      default: "box",
    },
    /** Positive integer number of base inventory units represented by 1 scanned package. */
    conversionFactor: {
      type: Number,
      default: 1,
      min: 1,
      max: 10000,
      validate: Number.isInteger,
    },
    source: {
      type: String,
      enum: Object.values(BarcodeSourceEnum),
      default: BarcodeSourceEnum.MANUAL,
    },
    isVerified: {
      type: Boolean,
      default: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users", default: null },
  },
  {
    collection: "medicine_barcodes",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

// Active barcode uniqueness per tenant/global scope (allows clean reassignment after soft deactivation)
medicineBarcodeSchema.index(
  { ownerId: 1, barcode: 1 },
  {
    unique: true,
    partialFilterExpression: { isActive: true },
  },
);
medicineBarcodeSchema.index({ barcode: 1, isActive: 1, ownerId: 1 });
medicineBarcodeSchema.index({ medicineId: 1, isActive: 1 });

export const MedicineBarcodeModel =
  mongoose.models.medicine_barcodes ||
  mongoose.model("medicine_barcodes", medicineBarcodeSchema);
