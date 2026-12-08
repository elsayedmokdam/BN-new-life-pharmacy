import mongoose from "mongoose";
import { ReturnConditionEnum, SaleUnitEnum } from "../../common/enum/index.js";
import { immutableModel } from "./immutable.js";

const salesReturnItemSchema = new mongoose.Schema(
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
    salesInvoiceItemId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "sales_invoice_items",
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
    quantity: { type: Number, required: true, min: 1, validate: Number.isInteger },
    restockedQuantity: {
      type: Number,
      default: null,
      min: 0,
      validate: (v) => v === null || v === undefined || Number.isInteger(v),
    },
    nonStockedReturnedQuantity: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    returnUnit: {
      type: String,
      enum: Object.values(SaleUnitEnum),
      default: SaleUnitEnum.PACK,
    },
    returnUnitQuantity: {
      type: Number,
      min: 1,
      validate: (v) => v === undefined || v === null || Number.isInteger(v),
    },
    condition: {
      type: String,
      enum: Object.values(ReturnConditionEnum),
      required: true,
    },
    refundAmountMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    unitCostMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    restockedBatchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "stock_batches",
    },
  },
  {
    collection: "sales_return_items",
    timestamps: { createdAt: true, updatedAt: false },
    strict: true,
  },
);

salesReturnItemSchema.index({ salesReturnId: 1 });
salesReturnItemSchema.index({ salesInvoiceItemId: 1 });
salesReturnItemSchema.index({ ownerId: 1, branchId: 1, medicineId: 1, createdAt: -1 });
immutableModel(salesReturnItemSchema);

export const SalesReturnItemModel =
  mongoose.models.sales_return_items ||
  mongoose.model("sales_return_items", salesReturnItemSchema);
