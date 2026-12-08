import mongoose from "mongoose";
import { SaleUnitEnum } from "../../common/enum/index.js";

const batchAllocationSchema = new mongoose.Schema(
  {
    batchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "stock_batches",
      required: true,
    },
    batchNumber: { type: String, required: true },
    expiryDate: { type: Date, required: true },
    quantity: { type: Number, required: true, min: 1, validate: Number.isInteger },
    unitCostMinor: { type: Number, required: true, min: 0, validate: Number.isInteger },
  },
  { _id: false },
);

const salesInvoiceItemSchema = new mongoose.Schema(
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
    salesInvoiceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "sales_invoices",
      required: true,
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
    medicineNameSnapshot: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1, validate: Number.isInteger },
    returnedQuantity: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    returnedFromStockQuantity: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    // Owner-only out-of-stock / partial-stock fulfillment snapshots
    soldWithoutStock: { type: Boolean, default: false },
    fulfilledFromStockQuantity: {
      type: Number,
      default: null,
      min: 0,
      validate: (v) => v === null || v === undefined || Number.isInteger(v),
    },
    shortageQuantity: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    unitSellingPriceMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    discountMinor: { type: Number, default: 0, min: 0, validate: Number.isInteger },
    lineTotalMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    // Owner-only COGS fields (NEVER exposed to Staff)
    unitCostMinor: { type: Number, required: true, min: 0, validate: Number.isInteger },
    lineCogsMinor: { type: Number, required: true, min: 0, validate: Number.isInteger },
    fulfilledCogsMinor: {
      type: Number,
      default: null,
      min: 0,
      validate: (v) => v === null || v === undefined || Number.isInteger(v),
    },
    shortageUnitCostMinor: {
      type: Number,
      default: null,
      min: 0,
      validate: (v) => v === null || v === undefined || Number.isInteger(v),
    },
    shortageCogsMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    shortageCostSource: {
      type: String,
      enum: [
        "branch_wac",
        "tenant_default_cost",
        "medicine_default_cost",
        "owner_entered",
        null,
      ],
      default: null,
    },
    batchAllocations: { type: [batchAllocationSchema], default: [] },
    // Optional barcode & package/strip unit traceability metadata (`quantity` above is ALWAYS in integer base units)
    saleUnit: {
      type: String,
      enum: Object.values(SaleUnitEnum),
      default: SaleUnitEnum.PACK,
    },
    saleQuantity: {
      type: Number,
      min: 1,
      validate: (v) => v === undefined || v === null || Number.isInteger(v),
    },
    stripsPerPackSnapshot: {
      type: Number,
      default: 1,
      min: 1,
      max: 100,
      validate: Number.isInteger,
    },
    saleUnitPriceMinor: {
      type: Number,
      min: 0,
      validate: (v) => v === undefined || v === null || Number.isInteger(v),
    },
    scannedBarcode: { type: String, trim: true, maxlength: 64 },
    packageUnit: { type: String, trim: true, maxlength: 40 },
    conversionFactor: {
      type: Number,
      default: 1,
      min: 1,
      max: 10000,
      validate: Number.isInteger,
    },
    soldAt: { type: Date, default: Date.now, required: true },
  },
  {
    collection: "sales_invoice_items",
    timestamps: true,
    strict: true,
  },
);

salesInvoiceItemSchema.index({ salesInvoiceId: 1 });
salesInvoiceItemSchema.index({ ownerId: 1, scannedBarcode: 1 });
salesInvoiceItemSchema.index({ ownerId: 1, medicineId: 1, soldAt: -1 });
salesInvoiceItemSchema.index({ ownerId: 1, branchId: 1, soldAt: -1 });
salesInvoiceItemSchema.index({ ownerId: 1, branchId: 1, medicineId: 1, soldAt: -1 });

export const SalesInvoiceItemModel =
  mongoose.models.sales_invoice_items ||
  mongoose.model("sales_invoice_items", salesInvoiceItemSchema);
