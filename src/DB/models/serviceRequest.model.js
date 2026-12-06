import mongoose from "mongoose";
import {
  PlatformServiceCategoryEnum,
  PlatformServicePricingModeEnum,
  RoleEnum,
  ServiceRequestSourceEnum,
  ServiceRequestStatusEnum,
} from "../../common/enum/index.js";
import { CURRENCY } from "../../config.js";

const serviceSnapshotSchema = new mongoose.Schema(
  {
    nameEn: { type: String, required: true, trim: true },
    nameAr: { type: String, required: true, trim: true },
    shortDescriptionEn: { type: String, trim: true, default: "" },
    shortDescriptionAr: { type: String, trim: true, default: "" },
    category: {
      type: String,
      enum: Object.values(PlatformServiceCategoryEnum),
      default: PlatformServiceCategoryEnum.OTHER_SERVICES,
    },
    pricingMode: {
      type: String,
      enum: Object.values(PlatformServicePricingModeEnum),
      default: PlatformServicePricingModeEnum.CUSTOM_QUOTATION,
    },
    priceMinor: { type: Number, default: null },
    minPriceMinor: { type: Number, default: null },
    maxPriceMinor: { type: Number, default: null },
    currency: { type: String, default: CURRENCY },
    estimatedDeliveryEn: { type: String, trim: true, default: "" },
    estimatedDeliveryAr: { type: String, trim: true, default: "" },
  },
  { _id: false },
);

const serviceRequestItemSchema = new mongoose.Schema(
  {
    serviceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "platform_services",
      required: true,
    },
    quantity: {
      type: Number,
      default: 1,
      min: 1,
      max: 10000,
      validate: Number.isInteger,
    },
    notes: { type: String, trim: true, maxlength: 500, default: "" },
    serviceSnapshot: { type: serviceSnapshotSchema, required: true },
  },
  { _id: true },
);

const internalNoteSchema = new mongoose.Schema(
  {
    note: { type: String, required: true, trim: true, maxlength: 2000 },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },
    createdByName: { type: String, trim: true, default: "" },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true },
);

const serviceRequestActivitySchema = new mongoose.Schema(
  {
    action: { type: String, required: true, trim: true, maxlength: 80 },
    fromStatus: {
      type: String,
      enum: [...Object.values(ServiceRequestStatusEnum), null],
      default: null,
    },
    toStatus: {
      type: String,
      enum: [...Object.values(ServiceRequestStatusEnum), null],
      default: null,
    },
    message: { type: String, trim: true, maxlength: 2000, default: "" },
    isInternal: { type: Boolean, default: false },
    actorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    actorName: { type: String, trim: true, default: "" },
    actorRole: {
      type: String,
      enum: [...Object.values(RoleEnum), "public_visitor", null],
      default: null,
    },
    attachmentFileIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "files" }],
      default: [],
    },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true },
);

const serviceRequestSchema = new mongoose.Schema(
  {
    requestNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      immutable: true,
    },
    source: {
      type: String,
      enum: Object.values(ServiceRequestSourceEnum),
      default: ServiceRequestSourceEnum.AUTHENTICATED_OWNER,
      required: true,
    },

    // Trusted tenant/owner fields — populated strictly from authenticated session or verified Super Admin link
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    tenantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    ownerNameSnapshot: { type: String, trim: true, default: "" },
    pharmacyNameSnapshot: { type: String, trim: true, default: "" },
    ownerEmailSnapshot: { type: String, trim: true, default: "" },
    ownerPhoneSnapshot: { type: String, trim: true, default: "" },
    branchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "pharmacies",
      default: null,
    },
    branchNameSnapshot: { type: String, trim: true, default: "" },
    branchAddressSnapshot: { type: String, trim: true, default: "" },

    // Public visitor lead fields (never auto-associated with an existing tenant)
    leadContactName: { type: String, trim: true, maxlength: 140, default: "" },
    leadPhone: { type: String, trim: true, maxlength: 40, default: "" },
    leadEmail: { type: String, trim: true, maxlength: 140, default: "" },
    leadPharmacyName: { type: String, trim: true, maxlength: 160, default: "" },
    leadLocation: { type: String, trim: true, maxlength: 300, default: "" },
    leadVerifiedAt: { type: Date, default: null },
    leadLinkedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },

    // Requested services (with immutable snapshots)
    items: {
      type: [serviceRequestItemSchema],
      required: true,
      validate: (arr) => Array.isArray(arr) && arr.length >= 1 && arr.length <= 20,
    },

    // Submission details
    address: { type: String, trim: true, maxlength: 400, default: "" },
    alternativePhone: { type: String, trim: true, maxlength: 40, default: "" },
    preferredContactTime: {
      type: String,
      trim: true,
      maxlength: 140,
      default: "",
    },
    additionalDetails: {
      type: String,
      trim: true,
      maxlength: 3000,
      default: "",
    },
    attachmentFileIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: "files" }],
      default: [],
    },
    idempotencyKey: { type: String, trim: true, maxlength: 120, default: null },

    // Workflow & informational quotation/commercial tracking (NO automatic billing)
    status: {
      type: String,
      enum: Object.values(ServiceRequestStatusEnum),
      default: ServiceRequestStatusEnum.NEW_REQUEST,
      required: true,
    },
    assignedAdminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    quotedPriceMinor: {
      type: Number,
      default: null,
      min: 0,
      validate: (v) => v === null || v === undefined || Number.isInteger(v),
    },
    quotationNotes: { type: String, trim: true, maxlength: 2000, default: "" },
    quotationSharedAt: { type: Date, default: null },
    finalAgreedPriceMinor: {
      type: Number,
      default: null,
      min: 0,
      validate: (v) => v === null || v === undefined || Number.isInteger(v),
    },
    expectedCompletionDate: { type: Date, default: null },
    followUpDate: { type: Date, default: null },
    needsOwnerInfo: { type: Boolean, default: false },
    infoRequestMessage: {
      type: String,
      trim: true,
      maxlength: 1500,
      default: "",
    },
    communicationOutcome: {
      type: String,
      trim: true,
      maxlength: 1500,
      default: "",
    },
    rejectionReason: { type: String, trim: true, maxlength: 1000, default: "" },
    cancellationReason: {
      type: String,
      trim: true,
      maxlength: 1000,
      default: "",
    },
    cancelledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    cancelledAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },

    // STRICTLY private Super Admin internal notes (NEVER returned to owners)
    internalNotes: { type: [internalNoteSchema], default: [] },

    // Complete request activity history (owner API strips entries where isInternal === true)
    activities: { type: [serviceRequestActivitySchema], default: [] },
  },
  {
    collection: "service_requests",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

serviceRequestSchema.index({ ownerId: 1, createdAt: -1 });
serviceRequestSchema.index({ status: 1, createdAt: -1 });
serviceRequestSchema.index({ source: 1, status: 1, createdAt: -1 });
serviceRequestSchema.index({ assignedAdminId: 1, status: 1 });
serviceRequestSchema.index({ followUpDate: 1, status: 1 });
serviceRequestSchema.index({ "items.serviceId": 1 });
serviceRequestSchema.index(
  { ownerId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: {
      ownerId: { $type: "objectId" },
      idempotencyKey: { $type: "string" },
    },
  },
);

export const ServiceRequestModel =
  mongoose.models.service_requests ||
  mongoose.model("service_requests", serviceRequestSchema);
