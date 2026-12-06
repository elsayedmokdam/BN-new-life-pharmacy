import mongoose from "mongoose";
import {
  LegacyReadablePackagingTypes,
  PackagingTypeEnum,
} from "../../common/enum/index.js";

const medicineCatalogSchema = new mongoose.Schema(
  {
    source: {
      type: String,
      required: true,
      trim: true,
      default: "eg_drugs_json",
    },
    sourceId: {
      type: Number,
      required: true,
    },
    sourceSlug: {
      type: String,
      trim: true,
      default: "",
    },
    nameEn: {
      type: String,
      required: true,
      trim: true,
      maxlength: 250,
    },
    nameAr: {
      type: String,
      trim: true,
      maxlength: 250,
      default: "",
    },
    normalizedName: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    activeIngredient: {
      type: String,
      trim: true,
      maxlength: 500,
      default: "",
    },
    manufacturer: {
      type: String,
      trim: true,
      maxlength: 250,
      default: "",
    },
    dosageForm: {
      type: String,
      trim: true,
      maxlength: 100,
      default: "",
    },
    legacyDosageForm: {
      type: String,
      trim: true,
      maxlength: 100,
      default: null,
    },
    dosageFormReviewRequired: {
      type: Boolean,
      default: false,
    },
    strength: {
      type: String,
      trim: true,
      maxlength: 100,
      default: "",
    },
    category: {
      type: String,
      trim: true,
      maxlength: 200,
      default: "",
    },
    usesAr: {
      type: String,
      trim: true,
      maxlength: 4000,
      default: "",
    },
    unitsPerPackage: {
      type: Number,
      default: 1,
      min: 1,
    },
    isStripBased: {
      type: Boolean,
      default: false,
    },
    stripsPerPack: {
      type: Number,
      default: 1,
      min: 1,
      max: 100,
      validate: Number.isInteger,
    },
    packagingType: {
      type: String,
      enum: LegacyReadablePackagingTypes,
      default: PackagingTypeEnum.WHOLE_PACK,
    },
    referencePriceMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    oldReferencePriceMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    // Non-unique normalized barcode because reference dataset contains 398 colliding barcodes
    barcode: {
      type: String,
      trim: true,
      maxlength: 64,
      default: null,
    },
    rawBarcode: {
      type: String,
      trim: true,
      maxlength: 128,
      default: "",
    },
    barcodes: {
      type: [String],
      default: [],
    },
    barcodeFormat: {
      type: String,
      trim: true,
      default: null,
    },
    barcodeValidSource: {
      type: Boolean,
      default: false,
    },
    barcodeChecksumValid: {
      type: Boolean,
      default: null,
    },
    hasDuplicateBarcode: {
      type: Boolean,
      default: false,
    },
    rawRecord: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    importedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    collection: "medicine_catalog",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

// Idempotent source uniqueness key
medicineCatalogSchema.index({ source: 1, sourceId: 1 }, { unique: true });
// Fast non-unique barcode lookup indexes
medicineCatalogSchema.index({ barcode: 1 });
medicineCatalogSchema.index({ barcodes: 1 });
// Fast bilingual & OCR matching indexes
medicineCatalogSchema.index({ normalizedName: 1 });
medicineCatalogSchema.index({ nameAr: 1 });
medicineCatalogSchema.index({ activeIngredient: 1 });
medicineCatalogSchema.index({ activeIngredient: 1, dosageForm: 1 });
medicineCatalogSchema.index({ dosageForm: 1, strength: 1 });

export const MedicineCatalogModel =
  mongoose.models.medicine_catalog ||
  mongoose.model("medicine_catalog", medicineCatalogSchema);
