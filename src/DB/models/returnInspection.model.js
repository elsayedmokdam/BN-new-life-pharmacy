import mongoose from "mongoose";

/**
 * Tracks quarantined customer return items awaiting physical inspection.
 * Keeps `SalesReturnModel` strictly immutable while allowing inspected stock to
 * move into sellable inventory OR loss write-off cleanly and atomically.
 */
const returnInspectionSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    branchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "pharmacies",
      required: true,
    },
    salesReturnId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "sales_returns",
      required: true,
    },
    salesReturnItemId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "sales_return_items",
    },
    medicineId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "medicines",
      default: null,
    },
    catalogRefId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "medicine_catalog",
      default: null,
    },
    targetBatchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "stock_batches",
    },
    quantity: { type: Number, required: true, min: 1, validate: Number.isInteger },
    restockableQuantity: {
      type: Number,
      default: null,
      min: 0,
      validate: (v) => v === null || v === undefined || Number.isInteger(v),
    },
    unitCostMinor: { type: Number, required: true, min: 0, validate: Number.isInteger },
    status: {
      type: String,
      enum: ["pending", "restocked_sellable", "damaged", "expired", "opened"],
      default: "pending",
      required: true,
    },
    inspectionNotes: { type: String, trim: true, maxlength: 1000 },
    inspectedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
    inspectedAt: { type: Date },
  },
  {
    collection: "return_inspections",
    timestamps: true,
    strict: true,
  },
);

returnInspectionSchema.index({ ownerId: 1, branchId: 1, status: 1, createdAt: -1 });
returnInspectionSchema.index({ ownerId: 1, status: 1, inspectedAt: -1 });
returnInspectionSchema.index({ salesReturnId: 1 });

export const ReturnInspectionModel =
  mongoose.models.return_inspections ||
  mongoose.model("return_inspections", returnInspectionSchema);
