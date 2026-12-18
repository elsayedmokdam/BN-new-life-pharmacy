import mongoose from "mongoose";
import { RoleEnum } from "../../common/enum/index.js";

const messageSchema = new mongoose.Schema(
  {
    role: {
      type: String,
      enum: ["user", "assistant"],
      required: true,
    },
    content: {
      type: String,
      required: true,
      trim: true,
      maxlength: 8000,
    },
    toolsUsed: {
      type: [String],
      default: () => [],
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false },
);

/**
 * Per-tenant, per-user AI Pharmacy Assistant conversation history.
 *
 * Security boundaries:
 * - Strictly scoped by `{ ownerId, userId }` (both immutable).
 * - Never treated as authorization for future turns: every chat request
 *   re-validates live subscription entitlements, RBAC permissions, and branch
 *   assignments against the authenticated session.
 */
const aiConversationSchema = new mongoose.Schema(
  {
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
    userRole: {
      type: String,
      enum: [RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF],
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    messages: {
      type: [messageSchema],
      default: () => [],
    },
    lastMessageAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    collection: "ai_conversations",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

aiConversationSchema.index({ ownerId: 1, userId: 1, lastMessageAt: -1 });
aiConversationSchema.index({ ownerId: 1, lastMessageAt: -1 });

export const AiConversationModel =
  mongoose.models.ai_conversations ||
  mongoose.model("ai_conversations", aiConversationSchema);
