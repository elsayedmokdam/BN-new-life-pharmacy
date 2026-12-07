import mongoose from "mongoose";

/**
 * Deduplication & audit log for Meta WhatsApp Webhook deliveries.
 * Guarantees idempotency when Meta retries webhook events.
 */
const whatsappWebhookEventSchema = new mongoose.Schema(
  {
    eventKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      maxlength: 220,
    },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    phoneNumberId: {
      type: String,
      trim: true,
      maxlength: 64,
      default: null,
    },
    eventKind: {
      type: String,
      enum: ["status_update", "inbound_message", "account_event", "other"],
      required: true,
    },
    statusValue: {
      type: String,
      trim: true,
      maxlength: 64,
      default: "",
    },
    processedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    collection: "whatsapp_webhook_events",
    timestamps: true,
    strict: true,
  },
);

whatsappWebhookEventSchema.index({ ownerId: 1, createdAt: -1 });
// Automatically purge webhook idempotency keys after 30 days
whatsappWebhookEventSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 30 * 24 * 60 * 60 },
);

export const WhatsappWebhookEventModel =
  mongoose.models.whatsapp_webhook_events ||
  mongoose.model("whatsapp_webhook_events", whatsappWebhookEventSchema);
