import mongoose from "mongoose";
import {
  PlatformServiceCategoryEnum,
  PlatformServicePlacementEnum,
  PlatformServicePricingModeEnum,
} from "../../common/enum/index.js";
import { CURRENCY } from "../../config.js";

const platformServiceSchema = new mongoose.Schema(
  {
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 120,
    },
    nameEn: { type: String, required: true, trim: true, maxlength: 160 },
    nameAr: { type: String, required: true, trim: true, maxlength: 160 },
    shortDescriptionEn: {
      type: String,
      required: true,
      trim: true,
      maxlength: 400,
    },
    shortDescriptionAr: {
      type: String,
      required: true,
      trim: true,
      maxlength: 400,
    },
    detailedDescriptionEn: {
      type: String,
      trim: true,
      maxlength: 4000,
      default: "",
    },
    detailedDescriptionAr: {
      type: String,
      trim: true,
      maxlength: 4000,
      default: "",
    },
    category: {
      type: String,
      enum: Object.values(PlatformServiceCategoryEnum),
      default: PlatformServiceCategoryEnum.OTHER_SERVICES,
      required: true,
    },
    pricingMode: {
      type: String,
      enum: Object.values(PlatformServicePricingModeEnum),
      default: PlatformServicePricingModeEnum.CUSTOM_QUOTATION,
      required: true,
    },
    priceMinor: {
      type: Number,
      default: null,
      min: 0,
      validate: (v) => v === null || v === undefined || Number.isInteger(v),
    },
    minPriceMinor: {
      type: Number,
      default: null,
      min: 0,
      validate: (v) => v === null || v === undefined || Number.isInteger(v),
    },
    maxPriceMinor: {
      type: Number,
      default: null,
      min: 0,
      validate: (v) => v === null || v === undefined || Number.isInteger(v),
    },
    currency: { type: String, default: CURRENCY, trim: true, uppercase: true },
    estimatedDeliveryEn: {
      type: String,
      trim: true,
      maxlength: 160,
      default: "",
    },
    estimatedDeliveryAr: {
      type: String,
      trim: true,
      maxlength: 160,
      default: "",
    },
    requirementsEn: { type: String, trim: true, maxlength: 2000, default: "" },
    requirementsAr: { type: String, trim: true, maxlength: 2000, default: "" },
    contactDeliveryInfoEn: {
      type: String,
      trim: true,
      maxlength: 1000,
      default: "",
    },
    contactDeliveryInfoAr: {
      type: String,
      trim: true,
      maxlength: 1000,
      default: "",
    },
    imageFileId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "files",
      default: null,
    },
    isActive: { type: Boolean, default: true },
    isPublished: { type: Boolean, default: false },
    isArchived: { type: Boolean, default: false },
    archivedAt: { type: Date, default: null },
    displayPlacements: {
      type: [String],
      enum: Object.values(PlatformServicePlacementEnum),
      default: () => [
        PlatformServicePlacementEnum.OWNER_SERVICES_PAGE,
        PlatformServicePlacementEnum.OWNER_DASHBOARD,
      ],
    },
    allowQuantity: { type: Boolean, default: true },
    isFeatured: { type: Boolean, default: false },
    sortOrder: { type: Number, default: 0, validate: Number.isInteger },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
  },
  {
    collection: "platform_services",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

platformServiceSchema.index({
  isActive: 1,
  isPublished: 1,
  isArchived: 1,
  displayPlacements: 1,
  sortOrder: 1,
});
platformServiceSchema.index({ category: 1, isArchived: 1, sortOrder: 1 });
platformServiceSchema.index({ imageFileId: 1 });

export const PlatformServiceModel =
  mongoose.models.platform_services ||
  mongoose.model("platform_services", platformServiceSchema);
