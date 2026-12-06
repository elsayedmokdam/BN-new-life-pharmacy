import mongoose from "mongoose";
import {
  RoleEnum,
  SupportTicketCategoryEnum,
  SupportTicketPriorityEnum,
  SupportTicketStatusEnum,
} from "../../common/enum/index.js";

const ticketMessageSchema = new mongoose.Schema(
  {
    senderId: { type: mongoose.Schema.Types.ObjectId, ref: "users", required: true },
    senderRole: {
      type: String,
      enum: Object.values(RoleEnum),
      required: true,
    },
    senderName: { type: String, trim: true },
    body: { type: String, required: true, trim: true, maxlength: 4000 },
    isInternal: { type: Boolean, default: false },
    attachmentFileIds: [
      { type: mongoose.Schema.Types.ObjectId, ref: "files" },
    ],
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true },
);

const ticketStatusHistorySchema = new mongoose.Schema(
  {
    fromStatus: { type: String, default: null },
    toStatus: {
      type: String,
      enum: Object.values(SupportTicketStatusEnum),
      required: true,
    },
    changedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users", required: true },
    changedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const supportTicketSchema = new mongoose.Schema(
  {
    ticketNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      immutable: true,
    },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    pharmacyNameSnapshot: { type: String, trim: true },
    ownerNameSnapshot: { type: String, trim: true },
    ownerEmailSnapshot: { type: String, trim: true },
    subject: { type: String, required: true, trim: true, maxlength: 200 },
    category: {
      type: String,
      enum: Object.values(SupportTicketCategoryEnum),
      default: SupportTicketCategoryEnum.TECHNICAL,
      required: true,
    },
    priority: {
      type: String,
      enum: Object.values(SupportTicketPriorityEnum),
      default: SupportTicketPriorityEnum.NORMAL,
      required: true,
    },
    status: {
      type: String,
      enum: Object.values(SupportTicketStatusEnum),
      default: SupportTicketStatusEnum.OPEN,
      required: true,
    },
    assignedAdminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      default: null,
    },
    messages: { type: [ticketMessageSchema], default: [] },
    statusHistory: { type: [ticketStatusHistorySchema], default: [] },
    firstRespondedAt: { type: Date, default: null },
    resolvedAt: { type: Date, default: null },
    closedAt: { type: Date, default: null },
    lastActivityAt: { type: Date, default: Date.now },
  },
  {
    collection: "support_tickets",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

supportTicketSchema.index({ ownerId: 1, lastActivityAt: -1 });
supportTicketSchema.index({ ownerId: 1, status: 1 });
supportTicketSchema.index({ status: 1, priority: -1, lastActivityAt: -1 });
supportTicketSchema.index({ assignedAdminId: 1, status: 1 });
supportTicketSchema.index({ category: 1, createdAt: -1 });

export const SupportTicketModel =
  mongoose.models.support_tickets ||
  mongoose.model("support_tickets", supportTicketSchema);
