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
