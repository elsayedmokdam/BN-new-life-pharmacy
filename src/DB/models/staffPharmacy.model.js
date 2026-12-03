import mongoose from "mongoose";

const staffPharmacySchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    staffId: {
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
    assignedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
  },
  {
    collection: "staff_pharmacies",
    timestamps: { createdAt: true, updatedAt: false },
    strict: true,
  },
);

staffPharmacySchema.index({ staffId: 1, branchId: 1 }, { unique: true });
staffPharmacySchema.index({ ownerId: 1, branchId: 1 });
staffPharmacySchema.index({ ownerId: 1, staffId: 1 });

export const StaffPharmacyModel =
  mongoose.models.staff_pharmacies ||
  mongoose.model("staff_pharmacies", staffPharmacySchema);
