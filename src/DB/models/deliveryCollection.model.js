import mongoose from "mongoose";
import {
  DeliveryPersonTypeEnum,
  PaymentMethodEnum,
} from "../../common/enum/index.js";
import { immutableModel } from "./immutable.js";

const deliveryCollectionSchema = new mongoose.Schema(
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
    shiftId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "shifts",
      default: null,
    },
    deliveryAssigneeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "delivery_personnel",
      default: null,
    },
    deliveryAssigneeSnapshot: {
      type: new mongoose.Schema(
        {
          fullName: { type: String, trim: true, maxlength: 120 },
          phone: { type: String, trim: true, maxlength: 25 },
          type: {
            type: String,
            enum: Object.values(DeliveryPersonTypeEnum),
          },
          companyName: { type: String, trim: true, maxlength: 140, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    expectedAmountMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    entryType: {
      type: String,
      enum: ["collection", "reversal", "adjustment"],
      default: "collection",
      required: true,
    },
    reversesCollectionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "delivery_collections",
      default: null,
    },
    remainingBeforeMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    collectedAmountMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isInteger,
    },
    remainingAfterMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    shortfallMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    excessMinor: {
      type: Number,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    shortfallResolution: {
      type: String,
      enum: ["keep_pending", "customer_unpaid", "rider_shortage", null],
      default: null,
    },
    shortfallAttribution: {
      type: String,
      enum: ["customer_unpaid", "rider_shortage", null],
      default: null,
    },
    discrepancyReason: {
      type: String,
      trim: true,
      maxlength: 1000,
      default: null,
    },
    overCollectionApprovedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    paymentMethod: {
      type: String,
      enum: Object.values(PaymentMethodEnum),
      required: true,
    },
    referenceNumber: { type: String, trim: true, maxlength: 100, default: null },
    receiptFileId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "files",
      default: null,
    },
    notes: { type: String, trim: true, maxlength: 1000, default: null },
    reconciledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    collectedAt: { type: Date, default: Date.now, required: true },
    reconciledAt: { type: Date, default: Date.now, required: true },
    idempotencyKey: { type: String, default: null },
  },
  {
    collection: "delivery_collections",
    timestamps: { createdAt: true, updatedAt: false },
    strict: true,
    strictQuery: true,
  },
);

deliveryCollectionSchema.index({ ownerId: 1, salesInvoiceId: 1, reconciledAt: -1 });
deliveryCollectionSchema.index({ ownerId: 1, branchId: 1, reconciledAt: -1 });
deliveryCollectionSchema.index({
  ownerId: 1,
  deliveryAssigneeId: 1,
  reconciledAt: -1,
});
deliveryCollectionSchema.index(
  { ownerId: 1, reversesCollectionId: 1 },
  {
    unique: true,
    partialFilterExpression: { reversesCollectionId: { $type: "objectId" } },
  },
);
deliveryCollectionSchema.index(
  { reconciledBy: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
  },
);

immutableModel(deliveryCollectionSchema);

export const DeliveryCollectionModel =
  mongoose.models.delivery_collections ||
  mongoose.model("delivery_collections", deliveryCollectionSchema);
