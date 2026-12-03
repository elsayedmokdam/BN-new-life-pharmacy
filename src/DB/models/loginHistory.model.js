import mongoose from "mongoose";
import { immutableModel } from "./immutable.js";

const loginHistorySchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "users" },
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: "users", default: null },
    email: { type: String, required: true, lowercase: true, trim: true },
    success: { type: Boolean, required: true },
    reason: String,
    ipAddress: String,
    userAgent: String,
  },
  {
    collection: "login_history",
    timestamps: { createdAt: true, updatedAt: false },
    strict: true,
  },
);

loginHistorySchema.index({ userId: 1, createdAt: -1 });
loginHistorySchema.index({ ownerId: 1, createdAt: -1 });
loginHistorySchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 60 * 60 * 24 * 180 },
);
immutableModel(loginHistorySchema);

export const LoginHistoryModel =
  mongoose.models.login_history ||
  mongoose.model("login_history", loginHistorySchema);
