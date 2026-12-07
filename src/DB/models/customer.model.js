import mongoose from "mongoose";
import { CustomerTypeEnum } from "../../common/enum/index.js";

const customerSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      immutable: true,
    },
    customerCode: {
      type: String,
      trim: true,
      maxlength: 12,
      default: null,
    },
    codeTier: {
      type: String,
      enum: ["3digit", "overflow_4digit"],
      default: "3digit",
    },
    // Sign convention: + credit with pharmacy, 0 settled, - debt owed to pharmacy
    balanceMinor: {
      type: Number,
      default: 0,
      validate: Number.isInteger,
    },
    lastTransactionAt: { type: Date, default: null },
    phone: {
      type: String,
      required: true,
      trim: true,
      maxlength: 25,
    },
    normalizedPhone: {
      type: String,
      required: true,
      trim: true,
      maxlength: 25,
    },
    name: {
      type: String,
      trim: true,
      maxlength: 120,
    },
    customerType: {
      type: String,
      enum: Object.values(CustomerTypeEnum),
      default: CustomerTypeEnum.INDIVIDUAL,
      required: true,
    },
    address: {
      type: String,
      trim: true,
      maxlength: 300,
    },
    notes: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    status: {
      type: String,
      enum: ["active", "inactive"],
      default: "active",
      required: true,
    },
    // WhatsApp Business Policy consent & 24h Customer Service Window tracking
    whatsappOptIn: { type: Boolean, default: false },
    whatsappOptInAt: { type: Date, default: null },
    whatsappOptOut: { type: Boolean, default: false },
    whatsappOptOutAt: { type: Date, default: null },
    lastWhatsappInboundAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
  },
  {
    collection: "customers",
    timestamps: true,
    strict: true,
    strictQuery: true,
  },
);

customerSchema.index({ ownerId: 1, normalizedPhone: 1 }, { unique: true });
customerSchema.index(
  { ownerId: 1, customerCode: 1 },
  {
    unique: true,
    partialFilterExpression: { customerCode: { $type: "string" } },
  },
);
customerSchema.index({ ownerId: 1, balanceMinor: 1 });
customerSchema.index({ ownerId: 1, customerType: 1 });
customerSchema.index({ ownerId: 1, name: 1 });
customerSchema.index({ ownerId: 1, createdAt: -1 });

export const CustomerModel =
  mongoose.models.customers || mongoose.model("customers", customerSchema);
