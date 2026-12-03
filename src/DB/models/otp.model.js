import mongoose from "mongoose";

const otpSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      index: true,
    },
    codeHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    resendCount: { type: Number, default: 0 },
    lastSentAt: { type: Date, default: Date.now },
    usedAt: Date,
    purpose: {
      type: String,
      enum: ["login", "password_reset"],
      default: "login",
      required: true,
      index: true,
    },
    resetTokenHash: String,
    resetAt: Date,
    ipAddress: String,
  },
  { collection: "otps", timestamps: { createdAt: true, updatedAt: false } },
);
otpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 3600 });

export const OtpModel =
  mongoose.models.otps || mongoose.model("otps", otpSchema);
