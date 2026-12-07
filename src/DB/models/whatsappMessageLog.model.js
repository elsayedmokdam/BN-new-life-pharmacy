import mongoose from "mongoose";
import { WhatsappMessageStatusEnum } from "../../common/enum/index.js";

const statusHistorySchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: Object.values(WhatsappMessageStatusEnum),
      required: true,
    },
    timestamp: {
      type: Date,
      default: Date.now,
    },
    errorCode: {
      type: String,
      trim: true,
      maxlength: 64,
      default: "",
    },
    errorMessage: {
      type: String,
      trim: true,
      maxlength: 500,
      default: "",
    },
  },
  { _id: false },
);

const whatsappMessageLogSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    channel: {
      type: String,
      enum: ["tenant", "platform"],
      default: "tenant",
      required: true,
    },
    direction: {
      type: String,
      enum: ["outbound", "inbound"],
      default: "outbound",
      required: true,
    },
    phoneNumberId: {
      type: String,
      trim: true,
      maxlength: 64,
      default: null,
    },
    metaMessageId: {
      type: String,
      trim: true,
      maxlength: 160,
      default: null,
    },
    recipientPhone: {
      type: String,
      trim: true,
      maxlength: 32,
      default: "",
    },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "customers",
      default: null,
    },
    eventType: {
      type: String,
      trim: true,
      maxlength: 64,
      default: "customer_notification",
    },
    messageType: {
      type: String,
      enum: ["template", "text", "other"],
      default: "text",
    },
    templateName: {
      type: String,
      trim: true,
      maxlength: 128,
      default: "",
    },
    languageCode: {
      type: String,
      trim: true,
      maxlength: 16,
      default: "ar",
    },
    bodyPreview: {
      type: String,
      trim: true,
      maxlength: 500,
      default: "",
    },
    status: {
      type: String,
      enum: Object.values(WhatsappMessageStatusEnum),
      default: WhatsappMessageStatusEnum.QUEUED,
      required: true,
    },
    statusHistory: {
      type: [statusHistorySchema],
      default: [],
    },
    errorCode: {
      type: String,
      trim: true,
      maxlength: 80,
      default: "",
    },
    errorMessage: {
      type: String,
      trim: true,
      maxlength: 500,
      default: "",
    },
    idempotencyKey: {
      type: String,
      trim: true,
      maxlength: 160,
      default: null,
    },
    entityType: {
      type: String,
      trim: true,
      maxlength: 64,
      default: "",
    },
    entityId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
  },
  {
    collection: "whatsapp_message_logs",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

whatsappMessageLogSchema.index({ ownerId: 1, createdAt: -1 });
whatsappMessageLogSchema.index({ ownerId: 1, status: 1, createdAt: -1 });
whatsappMessageLogSchema.index(
  { metaMessageId: 1 },
  {
    sparse: true,
  },
);
whatsappMessageLogSchema.index(
  { ownerId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: {
      idempotencyKey: { $type: "string", $gt: "" },
    },
  },
);
whatsappMessageLogSchema.index({ phoneNumberId: 1, createdAt: -1 });

export const WhatsappMessageLogModel =
  mongoose.models.whatsapp_message_logs ||
  mongoose.model("whatsapp_message_logs", whatsappMessageLogSchema);
