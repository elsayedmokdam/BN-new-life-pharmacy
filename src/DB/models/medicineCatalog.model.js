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
      trim: true,
      maxlength: 250,
      default: "",
    },
    nameAr: {
      type: String,
      trim: true,
      maxlength: 250,
      default: "",
    },
    normalizedName: {
      type: String,
      trim: true,
      lowercase: true,
      default: "",
    },
    scientificName: {
      type: String,
      trim: true,
      maxlength: 250,
      default: "",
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
    route: {
      type: String,
      trim: true,
      maxlength: 100,
      default: "",
    },
    dosageForm: {
      type: String,
      trim: true,
      maxlength: 100,
      default: "",
    },
    packageSize: {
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
    // Non-unique normalized barcode because imported reference dataset contains 398 colliding barcodes
    barcode: {
      type: String,
      trim: true,
      maxlength: 64,
      default: null,
    },
    // Canonical normalized string preserving leading zeros (never numeric)
    normalizedBarcode: {
      type: String,
      trim: true,
      maxlength: 64,
      default: null,
    },
    // Set ONLY on auto-contributed / manual records so unique partial index prevents concurrent duplicates
    // while staying 100% compatible with colliding barcodes in imported eg_drugs_json datasets.
    contributedUniqueBarcode: {
      type: String,
      trim: true,
      maxlength: 64,
      default: undefined,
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
    verificationStatus: {
      type: String,
      enum: ["verified", "pending", "incomplete", "conflict_review"],
      default: "verified",
    },
    dataCompleteness: {
      type: String,
      enum: ["complete", "partial", "barcode_only"],
      default: "complete",
    },
    conflictFlagged: {
      type: Boolean,
      default: false,
    },
    conflictNotes: {
      type: [String],
      default: [],
    },
    lastSyncedAt: {
      type: Date,
      default: null,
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
// Atomic uniqueness for auto-contributed/manual barcode records (compatible with legacy imported collisions)
medicineCatalogSchema.index(
  { contributedUniqueBarcode: 1 },
  {
    unique: true,
    partialFilterExpression: { contributedUniqueBarcode: { $type: "string" } },
  },
);
// Fast non-unique barcode lookup indexes
medicineCatalogSchema.index({ barcode: 1 });
medicineCatalogSchema.index({ normalizedBarcode: 1 });
medicineCatalogSchema.index({ barcodes: 1 });
medicineCatalogSchema.index({ verificationStatus: 1, conflictFlagged: 1 });
// Fast bilingual & OCR matching indexes
medicineCatalogSchema.index({ normalizedName: 1 });
medicineCatalogSchema.index({ nameAr: 1 });
medicineCatalogSchema.index({ activeIngredient: 1 });
medicineCatalogSchema.index({ activeIngredient: 1, dosageForm: 1 });
medicineCatalogSchema.index({ dosageForm: 1, strength: 1 });

export const MedicineCatalogModel =
  mongoose.models.medicine_catalog ||
  mongoose.model("medicine_catalog", medicineCatalogSchema);
