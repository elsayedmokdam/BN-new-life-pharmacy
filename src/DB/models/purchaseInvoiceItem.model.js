import mongoose from "mongoose";
import { DiscountTypeEnum, MedicineRankEnum } from "../../common/enum/index.js";

const purchaseInvoiceItemSchema = new mongoose.Schema(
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
    purchaseInvoiceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "purchase_invoices",
      required: true,
    },
    medicineId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "medicines",
      required: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isInteger,
    },
    bonusQuantity: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    returnedQuantity: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    /** Snapshot of medicine stripsPerPack at purchase time (1 for non-strip / legacy rows). */
    stripsPerPackSnapshot: {
      type: Number,
      default: 1,
      min: 1,
      max: 100,
      validate: Number.isInteger,
    },
    /** Total base inventory units received = (quantity + bonusQuantity) * stripsPerPackSnapshot. */
    receivedBaseUnits: {
      type: Number,
      min: 1,
      validate: (v) => v === undefined || v === null || Number.isInteger(v),
    },
    /** Total base inventory units returned to supplier from this purchase item. */
    returnedBaseUnits: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    unitPurchasePriceMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    discountType: {
      type: String,
      enum: Object.values(DiscountTypeEnum),
      default: DiscountTypeEnum.PERCENT,
    },
    // basis points if percent, minor units if amount
    discountValue: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    lineGrossTotalMinor: {
      type: Number,
      required: true,
      validate: Number.isInteger,
    },
    lineDiscountMinor: {
      type: Number,
      default: 0,
      validate: Number.isInteger,
    },
    lineNetTotalMinor: {
      type: Number,
      required: true,
      validate: Number.isInteger,
    },
    effectiveUnitCostMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    sellingPriceMinor: {
      type: Number,
      min: 0,
      validate: (v) => v == null || Number.isInteger(v),
    },
    /** Per-pack trade discount off selling price for scanner-priced items (already reflected in unitPurchasePriceMinor). */
    pharmacistDiscountMinor: {
      type: Number,
      min: 0,
      validate: (v) => v == null || Number.isInteger(v),
    },
    pharmacistDiscountType: {
      type: String,
      enum: Object.values(DiscountTypeEnum),
    },
    /** Basis points (e.g., 2500 = 25.00%) for scanner-priced items. */
    pharmacistDiscountPctBps: {
      type: Number,
      min: 0,
      max: 10000,
      validate: (v) => v == null || Number.isInteger(v),
    },
    pricingSource: {
      type: String,
      enum: ["barcode_scan", "manual", "ocr"],
    },
    /** Effective supplier discount in basis points (100 = 1.00%) using net cost / (paid + bonus). */
    effectiveDiscountPctBps: {
      type: Number,
      default: null,
      validate: (v) => v == null || Number.isInteger(v),
    },
    /** Owner-only purchase discount rank snapshot at purchase time (diamond | gold | silver | bronze). */
    purchaseDiscountRank: {
      type: String,
      enum: [...Object.values(MedicineRankEnum), null],
      default: null,
    },
    batchNumber: { type: String, required: true, trim: true, maxlength: 80 },
    expiryDate: { type: Date, required: true },
    scannedBarcode: { type: String, trim: true, maxlength: 64, default: null },
    createdBatchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "stock_batches",
    },
  },
  {
    collection: "purchase_invoice_items",
    timestamps: true,
    strict: true,
  },
);

purchaseInvoiceItemSchema.index({ purchaseInvoiceId: 1 });
purchaseInvoiceItemSchema.index({ ownerId: 1, medicineId: 1 });

export const PurchaseInvoiceItemModel =
  mongoose.models.purchase_invoice_items ||
  mongoose.model("purchase_invoice_items", purchaseInvoiceItemSchema);
