import mongoose from "mongoose";

/**
 * Single-use, short-lived CSRF/OAuth state tokens for Meta Embedded Signup.
 * Bound strictly to the authenticated (ownerId, userId).
 */
const whatsappOAuthStateSchema = new mongoose.Schema(
  {
    stateHash: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    consumedAt: {
      type: Date,
      default: null,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  {
    collection: "whatsapp_oauth_states",
    timestamps: true,
    strict: true,
  },
);

whatsappOAuthStateSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
whatsappOAuthStateSchema.index({ ownerId: 1, createdAt: -1 });

export const WhatsappOAuthStateModel =
  mongoose.models.whatsapp_oauth_states ||
  mongoose.model("whatsapp_oauth_states", whatsappOAuthStateSchema);
