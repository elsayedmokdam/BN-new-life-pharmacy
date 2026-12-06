/**
 * Normalizes phone numbers for consistent deduplication and sales-return verification.
 * Handles Egyptian local formats (`01XXXXXXXXX`, `201XXXXXXXXX`, `00201XXXXXXXXX`)
 * as well as international E.164-like numbers.
 */
export const normalizePhoneNumber = (raw) => {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/[\s\-().]/g, "");
  if (!cleaned) return "";

  if (cleaned.startsWith("00")) {
    const rest = cleaned.slice(2).replace(/\D/g, "");
    return rest ? `+${rest}` : "";
  }
  if (cleaned.startsWith("+")) {
    const digits = cleaned.slice(1).replace(/\D/g, "");
    return digits ? `+${digits}` : "";
  }

  const digits = cleaned.replace(/\D/g, "");
  // Egyptian mobile: 010/011/012/015 + 8 digits -> +201XXXXXXXXX
  if (/^01[0125]\d{8}$/.test(digits)) {
    return `+20${digits.slice(1)}`;
  }
  if (/^201[0125]\d{8}$/.test(digits)) {
    return `+${digits}`;
  }
  return digits;
};

/**
 * Normalizes a phone number into E.164-like format (+<digits>) when valid (7..15 digits).
 * Supports Egyptian local mobiles (`010/011/012/015`), landlines (`02...`), and international numbers.
 * Returns null if empty or invalid.
 */
export const normalizeInternationalPhone = (raw) => {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const normalized = normalizePhoneNumber(trimmed);
  if (!normalized) return null;
  const digits = normalized.replace(/^\+/, "");
  if (!/^\d{7,15}$/.test(digits)) return null;
  return normalized.startsWith("+") ? normalized : `+${digits}`;
};

/**
 * Normalizes a WhatsApp number into pure international digits (no leading '+') suitable for `https://wa.me/<digits>`.
 * Returns null if empty or invalid (must be 8..15 digits).
 */
export const normalizeWhatsAppDigits = (raw) => {
  const e164 = normalizeInternationalPhone(raw);
  if (!e164) return null;
  const digits = e164.replace(/^\+/, "");
  if (digits.length < 8 || digits.length > 15) return null;
  return digits;
};
