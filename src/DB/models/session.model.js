import mongoose from "mongoose";

const sessionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "users",
      required: true,
      index: true,
    },
    sessionTokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    lastActivityAt: { type: Date, default: Date.now },
    revokedAt: Date,
    ipAddress: String,
    userAgent: String,
  },
  { collection: "sessions", timestamps: { createdAt: true, updatedAt: false } },
);
// MongoDB removes expired sessions automatically
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const SessionModel =
  mongoose.models.sessions || mongoose.model("sessions", sessionSchema);
