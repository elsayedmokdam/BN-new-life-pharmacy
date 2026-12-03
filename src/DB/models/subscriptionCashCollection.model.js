import mongoose from "mongoose";
import { PaymentMethodEnum } from "../../common/enum/index.js";
import { CURRENCY } from "../../config.js";
import { immutableModel } from "./immutable.js";

// Strictly CASH ONLY manual collection recorded by an authorized Super Admin (BR-22)
const subscriptionCashCollectionSchema = new mongoose.Schema(
  {
    receiptNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    subscriptionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "subscriptions",
      required: true,
    },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    amountMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isInteger,
    },
    currency: { type: String, default: CURRENCY, uppercase: true },
    paymentMethod: {
      type: String,
      enum: [PaymentMethodEnum.CASH],
      default: PaymentMethodEnum.CASH,
      required: true,
      immutable: true,
    },
    collectedAt: { type: Date, required: true },
    recordedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    referenceNote: { type: String, trim: true, maxlength: 500 },
    receiptFileId: { type: mongoose.Schema.Types.ObjectId, ref: "files" },
  },
  {
    collection: "subscription_cash_collections",
    timestamps: { createdAt: true, updatedAt: false },
    strict: true,
  },
);

subscriptionCashCollectionSchema.index({ ownerId: 1, collectedAt: -1 });
subscriptionCashCollectionSchema.index({ recordedBy: 1, collectedAt: -1 });
subscriptionCashCollectionSchema.index({ subscriptionId: 1, collectedAt: -1 });
immutableModel(subscriptionCashCollectionSchema);

export const SubscriptionCashCollectionModel =
  mongoose.models.subscription_cash_collections ||
  mongoose.model(
    "subscription_cash_collections",
    subscriptionCashCollectionSchema,
  );
