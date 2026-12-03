import mongoose from "mongoose";

/**
 * Supplier Credit / Settlement Ledger generated upon Purchase Return approval.
 * Unique on `{ ownerId: 1, purchaseReturnId: 1 }` to prevent duplicate credits.
 */
const supplierCreditSchema = new mongoose.Schema(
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
    supplierId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "suppliers",
      required: true,
      immutable: true,
    },
    purchaseInvoiceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "purchase_invoices",
      required: true,
      immutable: true,
    },
    purchaseReturnId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "purchase_returns",
      required: true,
      immutable: true,
    },
    creditNumber: { type: String, required: true, trim: true },
    amountMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    status: {
      type: String,
      enum: ["open", "applied", "settled"],
      default: "open",
      required: true,
    },
    notes: { type: String, trim: true, maxlength: 1000 },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
  },
  {
    collection: "supplier_credits",
    timestamps: true,
    strict: true,
  },
);

supplierCreditSchema.index({ ownerId: 1, creditNumber: 1 }, { unique: true });
supplierCreditSchema.index(
  { ownerId: 1, purchaseReturnId: 1 },
  { unique: true },
);
supplierCreditSchema.index({ ownerId: 1, supplierId: 1, createdAt: -1 });

export const SupplierCreditModel =
  mongoose.models.supplier_credits ||
  mongoose.model("supplier_credits", supplierCreditSchema);
