import mongoose from "mongoose";
import { SupplierLedgerTypeEnum } from "../../common/enum/index.js";
import { immutableModel } from "./immutable.js";

/**
 * Append-only immutable Supplier Financial Ledger.
 * Sign convention (Payable from Pharmacy's perspective):
 *   + positive deltaMinor => Pharmacy owes supplier MORE (approved purchase, reversed payment)
 *   - negative deltaMinor => Pharmacy owes supplier LESS (supplier payment, purchase return, purchase cancel, standalone credit)
 */
const supplierLedgerSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    branchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "pharmacies",
      default: null,
    },
    supplierId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "suppliers",
      required: true,
    },
    type: {
      type: String,
      enum: Object.values(SupplierLedgerTypeEnum),
      required: true,
    },
    deltaMinor: {
      type: Number,
      required: true,
      validate: Number.isInteger,
    },
    sourceType: {
      type: String,
      enum: [
        "purchase_invoice",
        "purchase_return",
        "supplier_payment",
        "supplier_credit",
        "manual_adjustment",
      ],
      required: true,
    },
    sourceId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    referenceNumber: { type: String, trim: true, maxlength: 80, default: null },
    paymentMethod: { type: String, trim: true, maxlength: 40, default: null },
    receiptFileId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "files",
      default: null,
    },
    description: { type: String, trim: true, maxlength: 500, default: null },
    occurredAt: { type: Date, default: Date.now, required: true },
    performedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
  },
  {
    collection: "supplier_ledger",
    timestamps: { createdAt: true, updatedAt: false },
    strict: true,
    strictQuery: true,
  },
);

supplierLedgerSchema.index(
  { ownerId: 1, sourceType: 1, sourceId: 1, type: 1 },
  { unique: true },
);
supplierLedgerSchema.index({ ownerId: 1, supplierId: 1, occurredAt: 1, _id: 1 });
supplierLedgerSchema.index({ ownerId: 1, occurredAt: -1 });

immutableModel(supplierLedgerSchema);

export const SupplierLedgerModel =
  mongoose.models.supplier_ledger ||
  mongoose.model("supplier_ledger", supplierLedgerSchema);
