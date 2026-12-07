import mongoose from "mongoose";
import { WhatsappConnectionStatusEnum } from "../../common/enum/index.js";

const whatsappTemplateConfigSchema = new mongoose.Schema(
  {
    eventType: {
      type: String,
      required: true,
      trim: true,
      maxlength: 64,
    },
    templateName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
    },
    languageCode: {
      type: String,
      trim: true,
      maxlength: 16,
      default: "ar",
    },
    category: {
      type: String,
      enum: ["UTILITY", "MARKETING", "AUTHENTICATION"],
      default: "UTILITY",
    },
    enabled: {
      type: Boolean,
      default: true,
    },
  },
  { _id: false },
);

/**
 * Per-tenant Meta WhatsApp Cloud API integration (`whatsapp_integrations`).
 *
 * Security & Isolation:
 * - Strictly 1 active connection per tenant (`ownerId` / `tenantId`).
 * - Unique ownership of `phoneNumberId` across tenants when non-null.
 * - `encryptedAccessToken` uses AES-256-GCM and is `select: false` so it is
 *   never returned accidentally by queries or serialized to the frontend.
 */
const whatsappIntegrationSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      unique: true,
      immutable: true,
    },
    provider: {
      type: String,
      enum: ["meta"],
      default: "meta",
      required: true,
    },
    wabaId: {
      type: String,
      trim: true,
      maxlength: 64,
      default: null,
    },
    phoneNumberId: {
      type: String,
      trim: true,
      maxlength: 64,
      default: null,
    },
    displayPhoneNumber: {
      type: String,
      trim: true,
      maxlength: 40,
      default: "",
    },
    verifiedName: {
      type: String,
      trim: true,
      maxlength: 160,
      default: "",
    },
    qualityRating: {
      type: String,
      trim: true,
      maxlength: 40,
      default: "",
    },
    encryptedAccessToken: {
      type: String,
      default: null,
      select: false,
    },
    tokenExpiresAt: {
      type: Date,
      default: null,
    },
    connectionStatus: {
      type: String,
      enum: Object.values(WhatsappConnectionStatusEnum),
      default: WhatsappConnectionStatusEnum.DISCONNECTED,
      required: true,
    },
    connectedAt: {
      type: Date,
      default: null,
    },
    disconnectedAt: {
      type: Date,
      default: null,
    },
    lastVerifiedAt: {
      type: Date,
      default: null,
    },
    webhookSubscribed: {
      type: Boolean,
      default: false,
    },
    lastError: {
      type: String,
      trim: true,
      maxlength: 1000,
      default: "",
    },
    lastErrorCode: {
      type: String,
      trim: true,
      maxlength: 80,
      default: "",
    },
    lastErrorAt: {
      type: Date,
      default: null,
    },
    templates: {
      type: [whatsappTemplateConfigSchema],
      default: [],
    },
    connectedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    disconnectedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
  },
  {
    collection: "whatsapp_integrations",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

// Unique ownership of phoneNumberId across tenants when connected/assigned
whatsappIntegrationSchema.index(
  { phoneNumberId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      phoneNumberId: { $type: "string", $gt: "" },
    },
  },
);
whatsappIntegrationSchema.index({ connectionStatus: 1, updatedAt: -1 });
whatsappIntegrationSchema.index({ wabaId: 1 });

export const WhatsappIntegrationModel =
  mongoose.models.whatsapp_integrations ||
  mongoose.model("whatsapp_integrations", whatsappIntegrationSchema);
