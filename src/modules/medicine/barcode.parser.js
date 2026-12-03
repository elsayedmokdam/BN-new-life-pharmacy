/**
 * Pharmaceutical & Retail Barcode Parser, Validator & Normalizer.
 *
 * Supports:
 * - 1D retail & industrial barcodes: EAN-13, EAN-8, UPC-A, UPC-E, GTIN-14, ITF, Code-39, Code-128
 * - 2D GS1 DataMatrix & GS1-128 pharmaceutical barcodes:
 *   - Parenthesized human-readable AI strings: "(01)06221234567890(17)271231(10)LOT1(21)SN1"
 *   - Raw scanner streams with symbology prefixes ("]d2", "]C1", "]e0", "]Q3") and FNC1 / ASCII GS (\x1d)
 *   - Application Identifiers: AI (01) GTIN, AI (10) Batch/Lot, AI (17) Expiry Date, AI (21) Serial Number
 *     (plus fixed-length date AIs 11, 13, 15 skipped cleanly)
 * - GS1 Mod-10 GTIN check-digit validation
 * - Strict GS1 YYMMDD expiry date validation (including special day "00" = last day of month)
 */

import { BarcodeFormatEnum } from "../../common/enum/index.js";

const GS = "\x1d";

const SYMBOLOGY_PREFIXES = [
  { prefix: "]d2", format: BarcodeFormatEnum.GS1_DATAMATRIX, isGs1: true },
  { prefix: "]C1", format: BarcodeFormatEnum.GS1_128, isGs1: true },
  { prefix: "]e0", format: BarcodeFormatEnum.GS1_128, isGs1: true },
  { prefix: "]Q3", format: BarcodeFormatEnum.QR, isGs1: true },
  { prefix: "]E0", format: null, isGs1: false },
  { prefix: "]I1", format: BarcodeFormatEnum.ITF, isGs1: false },
  { prefix: "]A0", format: BarcodeFormatEnum.CODE39, isGs1: false },
];

/**
 * Validates GS1 Mod-10 check digit for EAN-8 (8), UPC-A (12), EAN-13 (13), and GTIN-14 (14).
 */
export const validateGtinChecksum = (digits) => {
  if (!/^\d{8}$|^\d{12}$|^\d{13}$|^\d{14}$/.test(digits)) return false;
  const arr = digits.split("").map(Number);
  const checkDigit = arr[arr.length - 1];
  let sum = 0;
  // Standard GS1 weighting from right-most data digit alternating 3, 1, 3, 1...
  for (let i = arr.length - 2, pos = 0; i >= 0; i -= 1, pos += 1) {
    sum += arr[i] * (pos % 2 === 0 ? 3 : 1);
  }
  const expected = (10 - (sum % 10)) % 10;
  return checkDigit === expected;
};

/**
 * Expands an 8-digit UPC-E (with leading number system 0 or 1 and trailing check digit)
 * to its 12-digit UPC-A equivalent. Returns null if not a valid 8-digit UPC-E structure.
 */
export const expandUpceToUpca = (upce) => {
  if (!/^[01]\d{7}$/.test(upce)) return null;
  const ns = upce[0];
  const d1 = upce[1];
  const d2 = upce[2];
  const d3 = upce[3];
  const d4 = upce[4];
  const d5 = upce[5];
  const d6 = upce[6];
  const check = upce[7];

  let mfg;
  let item;
  if (d6 === "0" || d6 === "1" || d6 === "2") {
    mfg = `${d1}${d2}${d6}00`;
    item = `00${d3}${d4}${d5}`;
  } else if (d6 === "3") {
    mfg = `${d1}${d2}${d3}00`;
    item = `000${d4}${d5}`;
  } else if (d6 === "4") {
    mfg = `${d1}${d2}${d3}${d4}0`;
    item = `0000${d5}`;
  } else {
    mfg = `${d1}${d2}${d3}${d4}${d5}`;
    item = `0000${d6}`;
  }
  return `${ns}${mfg}${item}${check}`;
};

/**
 * Strictly parses GS1 YYMMDD expiry date.
 * - Supports GS1 day "00" (last day of the month, including leap years).
 * - Rejects invalid calendar months/days (e.g. month 13, Feb 30).
 */
export const parseGs1Expiry = (yymmdd, now = new Date()) => {
  if (!/^\d{6}$/.test(yymmdd)) {
    return {
      date: null,
      isExpired: false,
      error: `Invalid GS1 expiry date format: "${yymmdd}"`,
    };
  }
  const yy = parseInt(yymmdd.slice(0, 2), 10);
  const mm = parseInt(yymmdd.slice(2, 4), 10);
  let dd = parseInt(yymmdd.slice(4, 6), 10);

  if (mm < 1 || mm > 12) {
    return {
      date: null,
      isExpired: false,
      error: `Invalid expiry month "${yymmdd.slice(2, 4)}" in GS1 AI (17)`,
    };
  }

  // GS1 century window rule relative to current year
  const currentYear = now.getUTCFullYear();
  const baseCentury = Math.floor(currentYear / 100) * 100;
  let year = baseCentury + yy;
  const diff = year - currentYear;
  if (diff >= 51) year -= 100;
  else if (diff <= -50) year += 100;

  const maxDay = new Date(Date.UTC(year, mm, 0)).getUTCDate();
  if (dd === 0) dd = maxDay;
  if (dd < 1 || dd > maxDay) {
    return {
      date: null,
      isExpired: false,
      error: `Invalid expiry day "${yymmdd.slice(4, 6)}" for ${year}-${String(mm).padStart(2, "0")}`,
    };
  }

  const iso = `${year}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
  const todayIso = now.toISOString().slice(0, 10);
  return {
    date: iso,
    isExpired: iso <= todayIso,
    error: null,
  };
};

const parseParenthesizedGs1 = (input, now) => {
  const tokens = [...input.matchAll(/\((\d{2,4})\)([^()]*)/g)];
  if (!tokens.length) return null;

  const map = new Map();
  for (const [, ai, val] of tokens) {
    if (!map.has(ai)) map.set(ai, val.trim());
  }

  const gtin = map.get("01");
  if (!gtin) return null;

  const errors = [];
  if (!/^\d{14}$/.test(gtin)) {
    errors.push(`GS1 AI (01) GTIN must be 14 digits (got "${gtin}")`);
    return {
      gtin: null,
      expiryDate: null,
      isExpired: false,
      batchNumber: map.get("10") || null,
      serialNumber: map.get("21") || null,
      errors,
    };
  }

  let expiryDate = null;
  let isExpired = false;
  const expiryRaw = map.get("17");
  if (expiryRaw !== undefined && expiryRaw !== "") {
    const exp = parseGs1Expiry(expiryRaw, now);
    expiryDate = exp.date;
    isExpired = exp.isExpired;
    if (exp.error) errors.push(exp.error);
  }

  const batchRaw = map.get("10");
  const serialRaw = map.get("21");

  return {
    gtin,
    expiryDate,
    isExpired,
    batchNumber: batchRaw ? batchRaw.slice(0, 40) : null,
    serialNumber: serialRaw ? serialRaw.slice(0, 40) : null,
    errors,
  };
};

const parseRawGs1 = (input, hadGs1Prefix, now) => {
  const normalizedGs = input.replace(/\{GS\}|<GS>/gi, GS);
  const s = normalizedGs.startsWith(GS) ? normalizedGs.slice(1) : normalizedGs;
  const hasGsSep = s.includes(GS);

  // Raw GS1 stream must start with a known GS1 AI (01, 17, 10, 21) AND either have
  // a GS1 symbology prefix, an explicit GS separator, or start with 01 + 14 digits + trailing AIs.
  const startsWith01 = /^01\d{14}/.test(s);
  if (!startsWith01 && !hadGs1Prefix && !hasGsSep) return null;
  if (startsWith01 && s.length === 16 && !hadGs1Prefix) return null;

  let idx = 0;
  let gtin = null;
  let expiryDate = null;
  let isExpired = false;
  let batchNumber = null;
  let serialNumber = null;
  const errors = [];

  while (idx < s.length) {
    if (s[idx] === GS) {
      idx += 1;
      continue;
    }

    const ai2 = s.slice(idx, idx + 2);
    if (ai2 === "01" && idx + 16 <= s.length && /^\d{14}$/.test(s.slice(idx + 2, idx + 16))) {
      gtin = s.slice(idx + 2, idx + 16);
      idx += 16;
      continue;
    }
    if (ai2 === "17" && idx + 8 <= s.length && /^\d{6}$/.test(s.slice(idx + 2, idx + 8))) {
      const exp = parseGs1Expiry(s.slice(idx + 2, idx + 8), now);
      expiryDate = exp.date;
      isExpired = exp.isExpired;
      if (exp.error) errors.push(exp.error);
      idx += 8;
      continue;
    }
    if (
      (ai2 === "11" || ai2 === "13" || ai2 === "15") &&
      idx + 8 <= s.length &&
      /^\d{6}$/.test(s.slice(idx + 2, idx + 8))
    ) {
      idx += 8;
      continue;
    }
    if (ai2 === "10" || ai2 === "21") {
      idx += 2;
      const nextGs = s.indexOf(GS, idx);
      const end = nextGs === -1 ? s.length : nextGs;
      const value = s.slice(idx, end).trim();
      if (ai2 === "10" && !batchNumber && value) batchNumber = value.slice(0, 40);
      if (ai2 === "21" && !serialNumber && value) serialNumber = value.slice(0, 40);
      idx = end + (nextGs === -1 ? 0 : 1);
      continue;
    }

    // Stop gracefully on unrecognized trailing AI instead of looping forever
    break;
  }

  if (!gtin) return null;
  return { gtin, expiryDate, isExpired, batchNumber, serialNumber, errors };
};

/**
 * Parses, validates, and normalizes any scanned 1D or 2D GS1 barcode string.
 */
export const parseScannedBarcode = (rawInput, { now = new Date() } = {}) => {
  const raw = String(rawInput ?? "").trim();
  const warnings = [];
  const errors = [];

  // Strip optional scanner symbology identifier prefix
  let prefixFormat = null;
  let hadGs1Prefix = false;
  let body = raw;
  for (const spec of SYMBOLOGY_PREFIXES) {
    if (body.startsWith(spec.prefix)) {
      prefixFormat = spec.format;
      hadGs1Prefix = spec.isGs1;
      body = body.slice(spec.prefix.length);
      break;
    }
  }

  // Keep ASCII GS (\x1d) for variable-length GS1 AIs; strip other non-printable control chars
  const cleaned = body.replace(/[\x00-\x1c\x1e-\x1f\x7f]/g, "").trim();

  // 1. Attempt GS1 parsing (parenthesized or raw FNC1/GS stream)
  const gs1 =
    (cleaned.includes("(") ? parseParenthesizedGs1(cleaned, now) : null) ||
    parseRawGs1(cleaned, hadGs1Prefix, now);

  if (gs1) {
    errors.push(...gs1.errors);
    if (!gs1.gtin) {
      return {
        raw,
        normalized: "",
        barcode: "",
        gtin: null,
        isValidChecksum: false,
        batchNumber: gs1.batchNumber,
        expiryDate: gs1.expiryDate,
        isExpired: gs1.isExpired,
        serialNumber: gs1.serialNumber,
        format: prefixFormat ?? BarcodeFormatEnum.GS1_DATAMATRIX,
        isGs1: true,
        warnings,
        errors,
        lookupCandidates: [],
      };
    }

    const checksumValid = validateGtinChecksum(gs1.gtin);
    if (!checksumValid) {
      warnings.push("GTIN check digit is invalid");
    }
    if (gs1.isExpired) {
      warnings.push("Scanned expiry date has already passed");
    }

    // Pharmaceutical convention: 14-digit GTIN starting with 0 normalizes to 13-digit EAN-13
    const normalized = gs1.gtin.startsWith("0") ? gs1.gtin.slice(1) : gs1.gtin;
    const format =
      prefixFormat === BarcodeFormatEnum.GS1_128
        ? BarcodeFormatEnum.GS1_128
        : BarcodeFormatEnum.GS1_DATAMATRIX;

    return {
      raw,
      normalized,
      barcode: normalized,
      gtin: gs1.gtin,
      isValidChecksum: checksumValid,
      batchNumber: gs1.batchNumber,
      expiryDate: gs1.expiryDate,
      isExpired: gs1.isExpired,
      serialNumber: gs1.serialNumber,
      format,
      isGs1: true,
      warnings,
      errors,
      lookupCandidates: [...new Set([normalized, gs1.gtin].filter(Boolean))],
    };
  }

  // 2. Standard 1D / general barcode
  const code = cleaned.replace(/\x1d/g, "").trim();
  if (code.length < 3 || code.length > 64) {
    errors.push("Barcode length must be between 3 and 64 characters");
  }

  let format = prefixFormat ?? BarcodeFormatEnum.CODE128;
  let gtin = null;
  let isValidChecksum = null;
  const candidates = code ? [code] : [];

  if (/^\d{13}$/.test(code)) {
    format = BarcodeFormatEnum.EAN13;
    gtin = `0${code}`;
    isValidChecksum = validateGtinChecksum(code);
    if (!isValidChecksum) warnings.push("EAN-13 check digit is invalid");
    candidates.push(gtin);
  } else if (/^\d{8}$/.test(code)) {
    // Distinguish UPC-E (starts with 0/1 and expands to valid UPC-A) vs EAN-8
    const upca = expandUpceToUpca(code);
    const ean8Valid = validateGtinChecksum(code);
    const upceValid = upca ? validateGtinChecksum(upca) : false;

    if (!ean8Valid && upceValid && upca) {
      format = BarcodeFormatEnum.UPCE;
      gtin = `00${upca}`;
      isValidChecksum = true;
      candidates.push(upca, `0${upca}`, gtin);
    } else {
      format = BarcodeFormatEnum.EAN8;
      isValidChecksum = ean8Valid;
      if (!ean8Valid) warnings.push("EAN-8 check digit is invalid");
    }
  } else if (/^\d{12}$/.test(code)) {
    format = BarcodeFormatEnum.UPCA;
    gtin = `00${code}`;
    isValidChecksum = validateGtinChecksum(code);
    if (!isValidChecksum) warnings.push("UPC-A check digit is invalid");
    candidates.push(`0${code}`, gtin);
  } else if (/^\d{14}$/.test(code)) {
    format =
      prefixFormat === BarcodeFormatEnum.ITF
        ? BarcodeFormatEnum.ITF
        : BarcodeFormatEnum.GTIN14;
    gtin = code;
    isValidChecksum = validateGtinChecksum(code);
    if (!isValidChecksum) warnings.push("GTIN-14 check digit is invalid");
    if (code.startsWith("0")) {
      candidates.push(code.slice(1));
    }
  } else if (prefixFormat === BarcodeFormatEnum.ITF || (/^\d{6,14}$/.test(code) && code.length % 2 === 0)) {
    format = BarcodeFormatEnum.ITF;
  } else if (prefixFormat === BarcodeFormatEnum.CODE39 || (/^[0-9A-Z\-. $/+%]+$/.test(code) && /[A-Z]/.test(code) && !/[a-z]/.test(code))) {
    format = BarcodeFormatEnum.CODE39;
  }

  return {
    raw,
    normalized: code,
    barcode: code,
    gtin,
    isValidChecksum,
    batchNumber: null,
    expiryDate: null,
    isExpired: false,
    serialNumber: null,
    format,
    isGs1: false,
    warnings,
    errors,
    lookupCandidates: [...new Set(candidates.filter(Boolean))],
  };
};
