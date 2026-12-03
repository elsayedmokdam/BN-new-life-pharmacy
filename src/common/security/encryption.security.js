import crypto from "node:crypto";
import { SESSION_SECRET } from "../../config.js";

export const hashSessionToken = (token) =>
  crypto.createHmac("sha256", SESSION_SECRET).update(token).digest("hex");

export const hashResetToken = (token) =>
  crypto
    .createHmac("sha256", SESSION_SECRET)
    .update(`reset:${token}`)
    .digest("hex");

export const randomToken = (bytes = 32) =>
  crypto.randomBytes(bytes).toString("hex");

/** Cryptographically secure 6-digit code. */
export const createOTP = () =>
  String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");

export const sha256Buffer = (buffer) =>
  crypto.createHash("sha256").update(buffer).digest("hex");
