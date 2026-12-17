import mongoose from "mongoose";
import { BranchStatusEnum } from "../../common/enum/index.js";

const pharmacySchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 120,
    },
    address: {
      type: String,
      required: true,
      trim: true,
      maxlength: 300,
    },
    phone: {
      type: String,
      required: true,
      trim: true,
      maxlength: 25,
    },
    status: {
      type: String,
      enum: Object.values(BranchStatusEnum),
      default: BranchStatusEnum.ACTIVE,
      required: true,
    },
    receiptHeader: { type: String, trim: true, maxlength: 300 },
    receiptFooter: { type: String, trim: true, maxlength: 300 },
    location: {
      latitude: { type: Number, min: -90, max: 90, default: null },
      longitude: { type: Number, min: -180, max: 180, default: null },
    },
    allowedRadius: {
      type: Number,
      min: 10,
      max: 5000,
      default: 100,
    },
    geofenceEnabled: {
      type: Boolean,
      default: false,
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
  },
  {
    collection: "pharmacies",
    timestamps: true,
    strict: true,
    strictQuery: true,
    optimisticConcurrency: true,
  },
);

pharmacySchema.index({ ownerId: 1, name: 1 }, { unique: true });
pharmacySchema.index({ ownerId: 1, status: 1 });

export const PharmacyModel =
  mongoose.models.pharmacies || mongoose.model("pharmacies", pharmacySchema);
