import mongoose from "mongoose";
import {
  PrescriptionItemStatusEnum,
  PrescriptionScanStatusEnum,
  SaleUnitEnum,
} from "../../common/enum/index.js";

const confidenceTextField = new mongoose.Schema(
  {
    value: { type: String, trim: true, maxlength: 300, default: null },
    confidence: { type: Number, min: 0, max: 1, default: 0 },
  },
  { _id: false },
);

const prescriptionCandidateSchema = new mongoose.Schema(
  {
    medicineId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "medicines",
      required: true,
    },
    brandName: { type: String, required: true },
    brandNameAr: { type: String, default: null },
    genericName: { type: String, default: null },
    activeIngredient: { type: String, default: null },
    concentration: { type: String, default: null },
    dosageForm: { type: String, default: null },
    barcode: { type: String, default: null },
    isStripBased: { type: Boolean, default: false },
    stripsPerPack: { type: Number, default: 1 },
    sellingPriceMinor: { type: Number, default: 0 },
    stripSellingPriceMinor: { type: Number, default: null },
    availableQuantity: { type: Number, default: 0 },
    score: { type: Number, min: 0, max: 1, default: 0 },
    matchReasons: { type: [String], default: [] },
    mismatchWarnings: { type: [String], default: [] },
  },
  { _id: false },
);

const prescriptionLineSchema = new mongoose.Schema(
  {
    lineId: { type: String, required: true },
    // Immutable AI extraction snapshot (strictly separated from pharmacist edits)
    aiExtracted: {
      type: new mongoose.Schema(
        {
          originalText: { type: String, default: "" },
          recognizedName: { type: String, default: null },
          activeIngredient: { type: String, default: null },
          strength: { type: String, default: null },
          dosageForm: { type: String, default: null },
          quantity: { type: Number, default: null },
          dosageInstructions: { type: String, default: null },
          frequency: { type: String, default: null },
          duration: { type: String, default: null },
          additionalInstructions: { type: String, default: null },
          missingFields: { type: [String], default: [] },
          confidence: { type: Number, min: 0, max: 1, default: 0 },
        },
        { _id: false },
      ),
      required: true,
    },
    // Pharmacist-reviewed fields
    pharmacistEdited: { type: Boolean, default: false },
    editedFields: { type: [String], default: [] },
    editedMedicineName: { type: String, default: null },
    editedDosageInstructions: { type: String, default: null },
    selectedMedicineId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "medicines",
      default: null,
    },
    approvedQuantity: { type: Number, min: 1, default: null },
    approvedSaleUnit: {
      type: String,
      enum: Object.values(SaleUnitEnum),
      default: SaleUnitEnum.PACK,
    },
    // Always defaults false — pharmacist must explicitly review & approve
    approvedForInvoice: { type: Boolean, default: false },
    matchStatus: {
      type: String,
      enum: Object.values(PrescriptionItemStatusEnum),
      default: PrescriptionItemStatusEnum.NEEDS_REVIEW,
      required: true,
    },
    matchConfidence: { type: Number, min: 0, max: 1, default: 0 },
    mismatchWarnings: { type: [String], default: [] },
    candidates: { type: [prescriptionCandidateSchema], default: [] },
  },
  { _id: false },
);

const prescriptionScanSchema = new mongoose.Schema(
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
      immutable: true,
    },
    fileId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "files",
      default: null,
    },
    imageExpiresAt: { type: Date, required: true },
    imagePurgedAt: { type: Date, default: null },
    provider: { type: String, default: "pending", required: true },
    status: {
      type: String,
      enum: Object.values(PrescriptionScanStatusEnum),
      default: PrescriptionScanStatusEnum.PROCESSING,
      required: true,
    },
    idempotencyKey: { type: String, trim: true, maxlength: 80 },
    extractedHeader: {
      type: new mongoose.Schema(
        {
          patientName: { type: confidenceTextField, default: () => ({}) },
          doctorName: { type: confidenceTextField, default: () => ({}) },
          prescriptionDate: { type: confidenceTextField, default: () => ({}) },
          notes: { type: confidenceTextField, default: () => ({}) },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    reviewedHeader: {
      type: new mongoose.Schema(
        {
          patientName: { type: String, trim: true, maxlength: 200, default: null },
          doctorName: { type: String, trim: true, maxlength: 200, default: null },
          prescriptionDate: { type: String, trim: true, maxlength: 40, default: null },
          notes: { type: String, trim: true, maxlength: 1000, default: null },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    items: { type: [prescriptionLineSchema], default: [] },
    overallConfidence: { type: Number, min: 0, max: 1, default: 0 },
    warnings: { type: [String], default: [] },
    errorMessage: { type: String, default: null },
    quotaCharged: { type: Boolean, default: false },
    salesInvoiceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "sales_invoices",
      default: null,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    reviewedAt: { type: Date, default: null },
    confirmedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    confirmedAt: { type: Date, default: null },
  },
  {
    collection: "prescription_scans",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

prescriptionScanSchema.index({ ownerId: 1, branchId: 1, createdAt: -1 });
prescriptionScanSchema.index({ ownerId: 1, fileId: 1 });
prescriptionScanSchema.index({ ownerId: 1, salesInvoiceId: 1 }, { sparse: true });
prescriptionScanSchema.index({ imagePurgedAt: 1, imageExpiresAt: 1 });
prescriptionScanSchema.index(
  { createdBy: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
  },
);

export const PrescriptionScanModel =
  mongoose.models.prescription_scans ||
  mongoose.model("prescription_scans", prescriptionScanSchema);
