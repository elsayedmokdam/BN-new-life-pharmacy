import mongoose from "mongoose";
import { SupplierStatusEnum } from "../../common/enum/index.js";

const supplierSchema = new mongoose.Schema(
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
      maxlength: 140,
    },
    phone: { type: String, trim: true, maxlength: 25 },
    email: { type: String, trim: true, lowercase: true, maxlength: 120 },
    address: { type: String, trim: true, maxlength: 300 },
    notes: { type: String, trim: true, maxlength: 1000 },
    status: {
      type: String,
      enum: Object.values(SupplierStatusEnum),
      default: SupplierStatusEnum.ACTIVE,
      required: true,
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
  },
  {
    collection: "suppliers",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

supplierSchema.index({ ownerId: 1, name: 1 }, { unique: true });
supplierSchema.index({ ownerId: 1, status: 1 });

export const SupplierModel =
  mongoose.models.suppliers || mongoose.model("suppliers", supplierSchema);
