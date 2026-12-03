import mongoose from "mongoose";
import {
  LegacyReadablePackagingTypes,
  MedicineDataSourceEnum,
  MedicineRegistrationStatusEnum,
  MedicineScopeEnum,
  MedicineStatusEnum,
  MedicineVerificationStatusEnum,
  PackagingTypeEnum,
} from "../../common/enum/index.js";

const medicineSchema = new mongoose.Schema(
  {
    scope: {
      type: String,
      enum: Object.values(MedicineScopeEnum),
      default: MedicineScopeEnum.TENANT,
      required: true,
      immutable: true,
    },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
      immutable: true,
    },
    brandName: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 160,
    },
    brandNameAr: {
      type: String,
      trim: true,
      maxlength: 160,
    },
    genericName: {
      type: String,
      trim: true,
      maxlength: 160,
    },
    alternativeNames: {
      type: [String],
      default: [],
    },
    barcode: {
      type: String,
      trim: true,
      maxlength: 64,
    },
    manufacturer: { type: String, trim: true, maxlength: 140 },
    activeIngredient: { type: String, trim: true, maxlength: 200 },
    concentration: { type: String, trim: true, maxlength: 80 },
    dosageForm: { type: String, trim: true, maxlength: 80 },
    legacyDosageForm: { type: String, trim: true, maxlength: 80, default: null },
    dosageFormReviewRequired: { type: Boolean, default: false },
    packageSize: { type: String, trim: true, maxlength: 80 },
    unitOfMeasurement: { type: String, default: "box", trim: true, maxlength: 40 },
    // Strip-based packaging configuration (explicit fields; never overload source `units`)
    isStripBased: { type: Boolean, default: false },
    stripsPerPack: {
      type: Number,
      default: 1,
      min: 1,
      max: 100,
      validate: Number.isInteger,
    },
    unitsPerStrip: {
      type: Number,
      default: null,
      min: 1,
      max: 1000,
      validate: (v) => v === null || v === undefined || Number.isInteger(v),
    },
    packagingType: {
      type: String,
      enum: LegacyReadablePackagingTypes,
      default: PackagingTypeEnum.WHOLE_PACK,
    },
    imageUrl: { type: String, trim: true, maxlength: 500 },

    // Egyptian Drug Master Catalog provenance & verification metadata
    registrationNumber: { type: String, trim: true, maxlength: 80 },
    registrationStatus: {
      type: String,
      enum: Object.values(MedicineRegistrationStatusEnum),
      default: MedicineRegistrationStatusEnum.UNKNOWN,
    },
    dataSource: {
      type: String,
      enum: Object.values(MedicineDataSourceEnum),
      default: MedicineDataSourceEnum.MANUAL,
    },
    verificationStatus: {
      type: String,
      enum: Object.values(MedicineVerificationStatusEnum),
      default: MedicineVerificationStatusEnum.VERIFIED,
    },
    sourceRecordId: { type: String, trim: true, maxlength: 120 },
    catalogRefId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "medicine_catalog",
      default: null,
    },
    importedAt: { type: Date },
    verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
    verifiedAt: { type: Date },

    defaultPurchasePriceMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    defaultSellingPriceMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    defaultStripSellingPriceMinor: {
      type: Number,
      default: null,
      min: 0,
      validate: (v) => v === null || v === undefined || Number.isInteger(v),
    },
    status: {
      type: String,
      enum: Object.values(MedicineStatusEnum),
      default: MedicineStatusEnum.ACTIVE,
      required: true,
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
  },
  {
    collection: "medicines",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

medicineSchema.index(
  { ownerId: 1, barcode: 1 },
  {
    unique: true,
    partialFilterExpression: { barcode: { $type: "string", $gt: "" } },
  },
);
medicineSchema.index({ scope: 1, ownerId: 1, status: 1 });
medicineSchema.index({ scope: 1, ownerId: 1, dosageForm: 1, status: 1 });
medicineSchema.index({ barcode: 1, status: 1, scope: 1, ownerId: 1 });
medicineSchema.index({ brandName: 1 });
medicineSchema.index({ brandNameAr: 1 });
medicineSchema.index({ genericName: 1 });
medicineSchema.index({ activeIngredient: 1 });
medicineSchema.index({ registrationNumber: 1 });
medicineSchema.index({ dataSource: 1, verificationStatus: 1 });

export const MedicineModel =
  mongoose.models.medicines || mongoose.model("medicines", medicineSchema);
