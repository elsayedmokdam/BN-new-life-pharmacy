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
