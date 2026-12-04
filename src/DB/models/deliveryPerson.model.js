import mongoose from "mongoose";
import { DeliveryPersonTypeEnum } from "../../common/enum/index.js";

const deliveryPersonSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    type: {
      type: String,
      enum: Object.values(DeliveryPersonTypeEnum),
      required: true,
    },
    employeeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    branchIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "pharmacies",
      },
    ],
    fullName: { type: String, required: true, trim: true, maxlength: 120 },
    phone: { type: String, required: true, trim: true, maxlength: 25 },
    normalizedPhone: { type: String, trim: true, maxlength: 25, default: null },
    secondaryPhone: { type: String, trim: true, maxlength: 25, default: null },
    vehicleType: { type: String, trim: true, maxlength: 60, default: null },
    plateNumber: { type: String, trim: true, maxlength: 40, default: null },
    companyName: { type: String, trim: true, maxlength: 140, default: null },
    companyContactName: { type: String, trim: true, maxlength: 120, default: null },
    companyContactPhone: { type: String, trim: true, maxlength: 25, default: null },
    nationalIdMasked: { type: String, trim: true, maxlength: 30, default: null },
    nationalIdEncrypted: { type: String, select: false, default: null },
    notes: { type: String, trim: true, maxlength: 1000, default: null },
    isActive: { type: Boolean, default: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "users", required: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users", default: null },
  },
  {
    collection: "delivery_personnel",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

deliveryPersonSchema.index({ ownerId: 1, isActive: 1, type: 1 });
deliveryPersonSchema.index({ ownerId: 1, normalizedPhone: 1 });
deliveryPersonSchema.index(
  { ownerId: 1, employeeId: 1 },
  {
    unique: true,
    partialFilterExpression: { employeeId: { $type: "objectId" } },
  },
);

export const DeliveryPersonModel =
  mongoose.models.delivery_personnel ||
  mongoose.model("delivery_personnel", deliveryPersonSchema);
