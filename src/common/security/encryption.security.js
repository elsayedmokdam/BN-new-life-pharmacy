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

const deriveEncryptionKey = () =>
  crypto.createHash("sha256").update(`nlp-aes:${SESSION_SECRET}`).digest();

export const encryptSensitive = (plaintext) => {
  if (!plaintext || typeof plaintext !== "string") return null;
  const trimmed = plaintext.trim();
  if (!trimmed) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", deriveEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(trimmed, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
};

export const decryptSensitive = (ciphertext) => {
  if (!ciphertext || typeof ciphertext !== "string") return null;
  const parts = ciphertext.split(":");
  if (parts.length !== 3) return null;
  const [ivB64, tagB64, dataB64] = parts;
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    deriveEncryptionKey(),
    Buffer.from(ivB64, "base64"),
  );
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
};

export const maskNationalId = (value) => {
  if (!value || typeof value !== "string") return null;
  const clean = value.replace(/\s+/g, "");
  if (clean.length <= 4) return "*".repeat(clean.length);
  return `${"*".repeat(clean.length - 4)}${clean.slice(-4)}`;
};
