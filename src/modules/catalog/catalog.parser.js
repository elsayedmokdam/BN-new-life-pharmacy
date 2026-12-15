import { parseScannedBarcode } from "../medicine/barcode.parser.js";
import { classifyMedicinePackaging } from "../medicine/packaging.util.js";

const DOSAGE_FORM_PATTERNS = [
  [/\bf\.?c\.?\s*tabs?\b|\btablets?\b|\btabs?\b/i, "Tablet"],
  [/\bcaps(?:ules?)?\b|\bh\.?g\.?\s*caps/i, "Capsule"],
  [/\bsyrup\b/i, "Syrup"],
  [/\bsusp(?:ension)?\b/i, "Suspension"],
  [/\boint(?:ments?)?\b/i, "Ointment"],
  [/\bcreams?\b/i, "Cream"],
  [/\bgels?\b/i, "Gel"],
  [/\bsachets?\b/i, "Sachet"],
  [/\bamp(?:oule)?s?\b/i, "Ampoule"],
  [/\bvials?\b/i, "Vial"],
  [/\bspray\b/i, "Spray"],
  [/\bdrops?\b/i, "Drops"],
  [/\bsupp(?:ositor(?:y|ies))?\b|\bovules?\b/i, "Suppository"],
  [/\binhaler\b/i, "Inhaler"],
  [/\blotion\b/i, "Lotion"],
  [/\bsolution\b|\bsoln\b/i, "Solution"],
  [/\bpowder\b/i, "Powder"],
  [/\binj(?:ection)?\b|\bcartridges?\b|\bpen\b/i, "Injection"],
];

export const normalizeReferenceText = (value) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/\s+/g, " ");

const parsePriceToMinor = (raw) => {
  const s = String(raw ?? "").trim();
  if (!s) return 0;
  const num = Number(s);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100);
};

const extractStrength = (name) => {
  const m = String(name ?? "").match(
    /\b\d+(?:\.\d+)?\s*(?:mg|mcg|gm|g|ml|iu|i\.u\.|%|mg\/\d*ml|mcg\/ml)\b/i,
  );
  return m ? m[0].trim() : "";
};

const extractDosageForm = (name) => {
  const str = String(name ?? "");
  for (const [rx, label] of DOSAGE_FORM_PATTERNS) {
    if (rx.test(str)) return label;
  }
  return "";
};

/**
 * Safely repairs classic UTF-8-decoded-as-Latin-1 mojibake in Arabic text
 * (e.g. "Ø³ÙŠÙØªØ±ÙŠØ§ÙƒØ³ÙˆÙ†" -> "سيفترياكسون") without ever altering
 * valid UTF-8 Arabic or English strings.
 */
export const repairArabicMojibake = (raw) => {
  const s = String(raw ?? "");
  if (!s) return "";
  // Only attempt repair if the string contains typical Latin-1 UTF-8 Arabic lead bytes
  // (0xD8 = Ø, 0xD9 = Ù, 0xD7 = ×, 0xDB = Û) and no characters > 0xFF
  if (!/[ØÙ][\x80-\xBF]/.test(s)) return s;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 0xff) return s;
  }
  try {
    const decoded = Buffer.from(s, "latin1").toString("utf8");
    if (!decoded || decoded.includes("\uFFFD")) return s;
    // Accept decoded text only when it actually contains valid Arabic Unicode characters
    if (/[\u0600-\u06FF]/.test(decoded)) {
      return decoded;
    }
  } catch {
    /* keep original */
  }
  return s;
};

/**
 * Normalizes a lean document read from `medicine_catalog` so both canonically imported
 * records AND legacy raw `eg_drugs.json` records (e.g. direct mongoimport) expose the
 * exact `ReferenceCatalogEntry` contract consistently.
 */
export const normalizeCatalogReadRecord = (doc) => {
  if (!doc || typeof doc !== "object") return doc;

  const hasLegacyRawFields =
    doc.name !== undefined ||
    doc.arabic !== undefined ||
    doc.active !== undefined ||
    doc.company !== undefined ||
    doc.price !== undefined ||
    doc.oldprice !== undefined ||
    doc.description !== undefined ||
    doc.uses !== undefined ||
    doc.barcode_valid !== undefined;

  const rawNameEn = String(doc.nameEn || doc.name || "").trim();
  const rawNameAr = repairArabicMojibake(String(doc.nameAr || doc.arabic || "").trim());
  const displayName = rawNameEn || rawNameAr;

  const activeIngredient = repairArabicMojibake(
    String(doc.activeIngredient || doc.active || "").trim(),
  );
  const manufacturer = repairArabicMojibake(
    String(doc.manufacturer || doc.company || "").trim(),
  );
  const dosageForm =
    String(doc.dosageForm || "").trim() || extractDosageForm(displayName);
  const strength =
    String(doc.strength || "").trim() || extractStrength(displayName);
  const category = repairArabicMojibake(
    String(doc.category || doc.description || "").trim(),
  );
  const usesAr = repairArabicMojibake(
    String(doc.usesAr || doc.uses || "").trim(),
  ).slice(0, 4000);

  const unitsPerPackage =
    typeof doc.unitsPerPackage === "number" && doc.unitsPerPackage >= 1
      ? doc.unitsPerPackage
      : Math.max(1, parseInt(String(doc.units ?? "1"), 10) || 1);

  const referencePriceMinor =
    typeof doc.referencePriceMinor === "number" && doc.referencePriceMinor > 0
      ? doc.referencePriceMinor
      : doc.price !== undefined && doc.price !== null && String(doc.price).trim() !== ""
        ? parsePriceToMinor(doc.price)
        : (doc.referencePriceMinor ?? 0);

  const oldReferencePriceMinor =
    typeof doc.oldReferencePriceMinor === "number" && doc.oldReferencePriceMinor > 0
      ? doc.oldReferencePriceMinor
      : doc.oldprice !== undefined && doc.oldprice !== null && String(doc.oldprice).trim() !== ""
        ? parsePriceToMinor(doc.oldprice)
        : (doc.oldReferencePriceMinor ?? 0);

  const barcode =
    doc.barcode !== undefined && doc.barcode !== null && String(doc.barcode).trim() !== ""
      ? String(doc.barcode).trim()
      : null;

  const barcodes = Array.isArray(doc.barcodes) && doc.barcodes.length > 0
    ? doc.barcodes.map((b) => String(b).trim()).filter(Boolean)
    : barcode
      ? [barcode]
      : [];

  const barcodeValidSource =
    typeof doc.barcodeValidSource === "boolean"
      ? doc.barcodeValidSource
      : String(doc.barcode_valid ?? "") === "1";

  const sourceId =
    doc.sourceId !== undefined && doc.sourceId !== null
      ? doc.sourceId
      : doc.id !== undefined && doc.id !== null
        ? Number(doc.id) || doc.id
        : 0;

  const sourceSlug = String(doc.sourceSlug || doc.slug || "").trim();

  // Fast path: if record already has canonical fields/types and no mojibake changes, return doc as-is
  if (
    !hasLegacyRawFields &&
    typeof doc.nameEn === "string" &&
    typeof doc.referencePriceMinor === "number" &&
    Array.isArray(doc.barcodes) &&
    rawNameAr === (doc.nameAr ?? "") &&
    usesAr === (doc.usesAr ?? "") &&
    activeIngredient === (doc.activeIngredient ?? "") &&
    manufacturer === (doc.manufacturer ?? "") &&
    category === (doc.category ?? "") &&
    dosageForm === (doc.dosageForm ?? "") &&
    strength === (doc.strength ?? "")
  ) {
    return doc;
  }

  return {
    ...doc,
    source: doc.source || "eg_drugs_json",
    sourceId,
    sourceSlug,
    nameEn: displayName,
    nameAr: rawNameAr,
    normalizedName: doc.normalizedName || normalizeReferenceText(displayName),
    activeIngredient,
    manufacturer,
    dosageForm,
    strength,
    category,
    usesAr,
    unitsPerPackage,
    referencePriceMinor,
    oldReferencePriceMinor,
    barcode,
    rawBarcode: doc.rawBarcode || barcode || "",
    barcodes,
    barcodeValidSource,
  };
};

/**
 * Pure parser & data-quality analyzer for `eg_drugs.json` (and compatible arrays).
 * Never mutates the database and never discards original JSON fields (`rawRecord`).
 */
export const parseEgDrugsRecords = (records, { source = "eg_drugs_json" } = {}) => {
  if (!Array.isArray(records)) {
    throw new Error("Catalog dataset must be a JSON array of records");
  }

  const seenSourceIds = new Set();
  const barcodeCounts = new Map();
  const docs = [];

  const report = {
    source,
    totalRecords: records.length,
    recordsWithBarcode: 0,
    recordsWithoutBarcode: 0,
    validBarcodes: 0,
    invalidBarcodes: 0,
    nonChecksumBarcodes: 0,
    duplicateSourceIds: 0,
    duplicateBarcodeValues: 0,
    recordsSharingDuplicateBarcode: 0,
    missingFields: {
      name: 0,
      arabic: 0,
      active: 0,
      company: 0,
      price: 0,
      units: 0,
    },
    preparedCount: 0,
  };

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec || typeof rec !== "object") continue;

    const sourceId = Number(rec.id ?? i + 1);
    if (seenSourceIds.has(sourceId)) {
      report.duplicateSourceIds++;
      continue;
    }
    seenSourceIds.add(sourceId);

    const nameEn = String(rec.name ?? "").trim();
    const nameAr = String(rec.arabic ?? "").trim();
    const activeIngredient = String(rec.active ?? "").trim();
    const manufacturer = String(rec.company ?? "").trim();
    const priceStr = String(rec.price ?? "").trim();
    const unitsNum = Math.max(1, parseInt(String(rec.units ?? "1"), 10) || 1);

    if (!nameEn) report.missingFields.name++;
    if (!nameAr) report.missingFields.arabic++;
    if (!activeIngredient) report.missingFields.active++;
    if (!manufacturer) report.missingFields.company++;
    if (!priceStr) report.missingFields.price++;
    if (!String(rec.units ?? "").trim()) report.missingFields.units++;

    if (!nameEn && !nameAr) continue;

    const rawBarcode = String(rec.barcode ?? "").trim();
    let barcode = null;
    let barcodes = [];
    let barcodeFormat = null;
    let barcodeChecksumValid = null;
    const barcodeValidSource = String(rec.barcode_valid ?? "") === "1";

    if (rawBarcode) {
      report.recordsWithBarcode++;
      const parsed = parseScannedBarcode(rawBarcode);
      barcode = parsed.barcode || rawBarcode;
      barcodeFormat = parsed.format || null;
      barcodeChecksumValid = parsed.isValidChecksum;
      barcodes = [...new Set([barcode, ...(parsed.lookupCandidates ?? [])])];

      if (parsed.errors.length > 0 || parsed.isValidChecksum === false) {
        report.invalidBarcodes++;
      } else if (parsed.isValidChecksum === true) {
        report.validBarcodes++;
      } else {
        report.nonChecksumBarcodes++;
      }

      barcodeCounts.set(barcode, (barcodeCounts.get(barcode) ?? 0) + 1);
    } else {
      report.recordsWithoutBarcode++;
    }

    const displayName = nameEn || nameAr;
    const dosageForm = extractDosageForm(displayName);
    const packaging = classifyMedicinePackaging({
      nameEn: displayName,
      nameAr,
      dosageForm,
      units: unitsNum,
    });
    docs.push({
      source,
      sourceId,
      sourceSlug: String(rec.slug ?? "").trim(),
      nameEn: displayName,
      nameAr,
      normalizedName: normalizeReferenceText(displayName),
      activeIngredient,
      manufacturer,
      dosageForm,
      strength: extractStrength(displayName),
      category: String(rec.description ?? "").trim(),
      usesAr: String(rec.uses ?? "").trim().slice(0, 4000),
      unitsPerPackage: unitsNum,
      isStripBased: packaging.isStripBased,
      stripsPerPack: packaging.stripsPerPack,
      packagingType: packaging.packagingType,
      referencePriceMinor: parsePriceToMinor(rec.price),
      oldReferencePriceMinor: parsePriceToMinor(rec.oldprice),
      barcode,
      rawBarcode,
      barcodes,
      barcodeFormat,
      barcodeValidSource,
      barcodeChecksumValid,
      hasDuplicateBarcode: false,
      rawRecord: rec,
    });
  }

  for (const [, count] of barcodeCounts.entries()) {
    if (count > 1) {
      report.duplicateBarcodeValues++;
      report.recordsSharingDuplicateBarcode += count;
    }
  }

  for (const doc of docs) {
    if (doc.barcode && (barcodeCounts.get(doc.barcode) ?? 0) > 1) {
      doc.hasDuplicateBarcode = true;
    }
  }

  report.preparedCount = docs.length;
  return { docs, report };
};
