import mongoose from "mongoose";
import {
  MarketplaceCategoryEnum,
  MarketplaceConditionEnum,
  MarketplaceContactMethodEnum,
  MarketplaceListingStatusEnum,
  MarketplacePriceBasisEnum,
  MarketplacePriceTypeEnum,
} from "../../common/enum/index.js";
import { CURRENCY } from "../../config.js";

const sellerInfoSchema = new mongoose.Schema(
  {
    ownerName: { type: String, required: true, trim: true, maxlength: 120 },
    pharmacyName: { type: String, required: true, trim: true, maxlength: 160 },
    cityOrGovernorate: { type: String, trim: true, maxlength: 120, default: "" },
    phone: { type: String, trim: true, maxlength: 30, default: "" },
    whatsapp: { type: String, trim: true, maxlength: 30, default: "" },
    additionalContact: { type: String, trim: true, maxlength: 300, default: "" },
    preferredContactMethods: {
      type: [String],
      enum: Object.values(MarketplaceContactMethodEnum),
      default: () => [MarketplaceContactMethodEnum.PHONE],
    },
  },
  { _id: false },
);

/**
 * Pharmacy Owners B2B Marketplace Listing.
 *
 * Architectural boundaries:
 * - Strictly decoupled from pharmacy inventory (`PharmacyStock`, `StockBatch`,
 *   `StockMovement`), purchases, sales, and financial ledgers.
 * - `ownerId` is ALWAYS derived from the server-side authenticated Owner context
 *   and is immutable.
 * - Intentionally readable across all authenticated Pharmacy Owners when published
 *   (drafts remain private to the publisher).
 */
const marketplaceListingSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      minlength: 3,
      maxlength: 160,
    },
    category: {
      type: String,
      enum: Object.values(MarketplaceCategoryEnum),
      required: true,
    },
    description: {
      type: String,
      required: true,
      trim: true,
      minlength: 10,
      maxlength: 4000,
    },
    productName: { type: String, trim: true, maxlength: 160, default: "" },
    brandOrManufacturer: {
      type: String,
      trim: true,
      maxlength: 140,
      default: "",
    },
    quantity: {
      type: Number,
      default: null,
      min: 0,
      max: 1_000_000_000,
    },
    unitOfMeasurement: { type: String, trim: true, maxlength: 60, default: "" },
    priceType: {
      type: String,
      enum: Object.values(MarketplacePriceTypeEnum),
      default: MarketplacePriceTypeEnum.FIXED,
      required: true,
    },
    priceBasis: {
      type: String,
      enum: Object.values(MarketplacePriceBasisEnum),
      default: MarketplacePriceBasisEnum.PER_UNIT,
      required: true,
    },
    priceMinor: {
      type: Number,
      default: null,
      min: 0,
      validate: (v) => v === null || v === undefined || Number.isInteger(v),
    },
    currency: {
      type: String,
      default: CURRENCY,
      trim: true,
      uppercase: true,
      maxlength: 10,
    },
    expiresAt: { type: Date, default: null },
    condition: {
      type: String,
      enum: Object.values(MarketplaceConditionEnum),
      default: MarketplaceConditionEnum.NOT_APPLICABLE,
    },
    cityOrGovernorate: { type: String, trim: true, maxlength: 120, default: "" },
    imageFileIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "files" }],
      default: () => [],
      validate: (arr) => Array.isArray(arr) && arr.length <= 5,
    },
    sellerInfo: {
      type: sellerInfoSchema,
      required: true,
    },
    status: {
      type: String,
      enum: Object.values(MarketplaceListingStatusEnum),
      default: MarketplaceListingStatusEnum.PUBLISHED,
      required: true,
    },
    publishedAt: { type: Date, default: null },
    soldAt: { type: Date, default: null },
    statusChangedAt: { type: Date, default: Date.now },
    // Lightweight counter ready for future Marketplace analytics
    viewsCount: { type: Number, default: 0, min: 0 },
  },
  {
    collection: "marketplace_listings",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

marketplaceListingSchema.index({ status: 1, publishedAt: -1, createdAt: -1 });
marketplaceListingSchema.index({ status: 1, category: 1, publishedAt: -1 });
marketplaceListingSchema.index({ status: 1, priceMinor: 1 });
marketplaceListingSchema.index({ status: 1, cityOrGovernorate: 1 });
marketplaceListingSchema.index({ status: 1, expiresAt: 1 });
marketplaceListingSchema.index({ ownerId: 1, status: 1, createdAt: -1 });

export const MarketplaceListingModel =
  mongoose.models.marketplace_listings ||
  mongoose.model("marketplace_listings", marketplaceListingSchema);
