import { escapeRegex } from "./pagination.js";

const ARABIC_DIACRITICS_RE = /[\u064B-\u065F\u0670\u0640]/g;

const ARABIC_CHAR_CLASS_MAP = new Map([
  ["ا", "[اأإآٱ]"],
  ["أ", "[اأإآٱ]"],
  ["إ", "[اأإآٱ]"],
  ["آ", "[اأإآٱ]"],
  ["ٱ", "[اأإآٱ]"],
  ["ة", "[ةه]"],
  ["ه", "[ةه]"],
  ["ى", "[ىي]"],
  ["ي", "[ىي]"],
  ["ؤ", "[ؤو]"],
  ["و", "[ؤو]"],
  ["ئ", "[ئىي]"],
]);

/**
 * Strips Arabic diacritics/tatweel, collapses whitespace, and caps length safely.
 */
export function normalizeSearchTerm(raw, maxLen = 120) {
  if (raw === null || raw === undefined) return "";
  return String(raw)
    .replace(ARABIC_DIACRITICS_RE, "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, maxLen);
}

/**
 * Builds a case-insensitive MongoDB-safe RegExp supporting English and Arabic
 * character normalization (أ/إ/آ/ا, ة/ه, ى/ي, ؤ/و) without risking ReDoS.
 */
export function buildMultilingualRegex(raw, maxLen = 120) {
  const clean = normalizeSearchTerm(raw, maxLen);
  if (!clean) return null;

  let pattern = "";
  for (const ch of clean) {
    if (ch === " ") {
      pattern += "\\s+";
      continue;
    }
    const mapped = ARABIC_CHAR_CLASS_MAP.get(ch);
    if (mapped) {
      pattern += mapped;
    } else {
      pattern += escapeRegex(ch);
    }
  }
  return new RegExp(pattern, "i");
}

/**
 * Splits a search query into whitespace-separated tokens (max 5) and returns
 * a MongoDB query clause where EVERY token must match at least one of `fields`
 * (e.g., "Panadol 500" matches brandName="Panadol" AND concentration="500mg").
 */
export function buildMultiFieldTextClause(raw, fields = []) {
  const clean = normalizeSearchTerm(raw);
  if (!clean || !fields.length) return null;

  const tokens = clean.split(" ").filter(Boolean).slice(0, 5);
  if (!tokens.length) return null;

  if (tokens.length === 1) {
    const rx = buildMultilingualRegex(tokens[0]);
    if (!rx) return null;
    return { $or: fields.map((field) => ({ [field]: rx })) };
  }

  const tokenClauses = tokens
    .map((tok) => {
      const rx = buildMultilingualRegex(tok);
      if (!rx) return null;
      return { $or: fields.map((field) => ({ [field]: rx })) };
    })
    .filter(Boolean);

  if (!tokenClauses.length) return null;
  return tokenClauses.length === 1 ? tokenClauses[0] : { $and: tokenClauses };
}
