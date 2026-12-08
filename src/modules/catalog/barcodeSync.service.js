/**
 * Automatic Barcode Synchronization Service for the Central Reference Medicine Catalog (`medicine_catalog`).
 *
 * Guarantees:
 * - Reuses existing `MedicineCatalogModel` (ZERO duplicate collections).
 * - Preserves leading zeros (barcodes are ALWAYS normalized strings, never numeric).
 * - Distinguishes verified imported reference data from automatically contributed invoice entries
 *   (`source: "invoice_purchase" | "invoice_sale" | "manual" | "imported"`,
 *    `verificationStatus: "verified" | "pending" | "incomplete" | "conflict_review"`).
 * - NEVER overwrites existing reliable reference data with empty, incomplete, or conflicting invoice data.
 * - Flags identity conflicts for review instead of silently merging two different medicines.
 * - Strict tenant isolation: ONLY global medicine identification attributes enter `medicine_catalog`;
 *   NEVER stores tenant IDs, selling/purchase prices, suppliers, customers, batches, or stock quantities.
 * - Atomic & concurrency-safe: catches MongoDB duplicate-key `11000` on `contributedUniqueBarcode`
 *   and cleanly reuses the existing record.
 * - Non-blocking & resilient: retries transient failures idempotently and logs observability metadata
 *   without ever failing or blocking Sales/Purchase invoices.
 */
import mongoose from "mongoose";
import { MedicineCatalogModel, nextSequence } from "../../DB/models/index.js";
import { parseScannedBarcode } from "../medicine/barcode.parser.js";
import { normalizeReferenceText } from "./catalog.parser.js";

export const CATALOG_SYNC_SOURCES = Object.freeze({
  INVOICE_PURCHASE: "invoice_purchase",
  INVOICE_SALE: "invoice_sale",
  MANUAL: "manual",
  IMPORTED: "imported",
});

const ALLOWED_SOURCES = new Set(Object.values(CATALOG_SYNC_SOURCES));

const cleanStr = (val, maxLen = 250) => {
  if (val === null || val === undefined) return "";
  const s = String(val).replace(/\s+/g, " ").trim();
  return s ? s.slice(0, maxLen) : "";
};

/**
 * Normalizes and validates a raw barcode string for catalog synchronization.
 * - Strictly preserves leading zeros (never casts to Number).
 * - Rejects empty, whitespace-only, control-char, or incomplete (< 3 / > 64 chars) strings.
 */
export const normalizeSyncBarcode = (raw) => {
  if (raw === null || raw === undefined) return null;
  const rawStr = String(raw).trim();
  if (!rawStr) return null;

  const parsed = parseScannedBarcode(rawStr);
  if (parsed.errors?.length > 0 || !parsed.barcode) return null;

  // Preserve exact string representation (leading zeros intact!)
  const normalized = String(parsed.barcode).trim();
  if (normalized.length < 3 || normalized.length > 64) return null;
  if (/[\r\n\t\0]/.test(normalized)) return null;

  // Reject pure punctuation or non-barcode prose strings
  if (!/^[A-Za-z0-9\-._/+]+$/.test(normalized)) return null;

  const lookupCandidates = [
    ...new Set([normalized, ...(parsed.lookupCandidates ?? [])].filter(Boolean)),
  ];

  return {
    raw: rawStr.slice(0, 128),
    normalized,
    format: parsed.format ?? null,
    isValidChecksum: parsed.isValidChecksum ?? null,
    lookupCandidates,
  };
};

/**
 * Strict whitelist of platform-level medicine identification attributes.
 * NEVER extracts tenant IDs, selling prices, purchase prices, discounts,
 * supplier info, customer info, batch numbers, expiry dates, or stock counts.
 */
export const extractSafeReferenceMetadata = (medicineLike = null) => {
  if (!medicineLike || typeof medicineLike !== "object") {
    return {
      nameEn: "",
      nameAr: "",
      scientificName: "",
      activeIngredient: "",
      manufacturer: "",
      category: "",
      route: "",
      dosageForm: "",
      strength: "",
      packageSize: "",
      unitsPerPackage: null,
      isStripBased: null,
      stripsPerPack: null,
      packagingType: null,
      hasAnyDetails: false,
      dataCompleteness: "barcode_only",
    };
  }

  const nameEn = cleanStr(
    medicineLike.nameEn || medicineLike.brandName || "",
    250,
  );
  const nameAr = cleanStr(
    medicineLike.nameAr || medicineLike.brandNameAr || "",
    250,
  );
  const scientificName = cleanStr(
    medicineLike.scientificName ||
      medicineLike.genericName ||
      medicineLike.activeIngredient ||
      "",
    250,
  );
  const activeIngredient = cleanStr(
    medicineLike.activeIngredient ||
      medicineLike.scientificName ||
      medicineLike.genericName ||
      "",
    500,
  );
  const manufacturer = cleanStr(medicineLike.manufacturer || "", 250);
  const category = cleanStr(
    medicineLike.category || medicineLike.drugClass || "",
    200,
  );
  const route = cleanStr(medicineLike.route || "", 100);
  const dosageForm = cleanStr(medicineLike.dosageForm || "", 100);
  const strength = cleanStr(
    medicineLike.strength || medicineLike.concentration || "",
    100,
  );
  const packageSize = cleanStr(
    medicineLike.packageSize || medicineLike.unitOfMeasurement || "",
    100,
  );

  const unitsPerPackage =
    Number.isInteger(medicineLike.unitsPerPackage) &&
    medicineLike.unitsPerPackage >= 1
      ? medicineLike.unitsPerPackage
      : null;
  const isStripBased =
    typeof medicineLike.isStripBased === "boolean"
      ? medicineLike.isStripBased
      : null;
  const stripsPerPack =
    Number.isInteger(medicineLike.stripsPerPack) &&
    medicineLike.stripsPerPack >= 1 &&
    medicineLike.stripsPerPack <= 100
      ? medicineLike.stripsPerPack
      : null;
  const packagingType = cleanStr(medicineLike.packagingType || "", 40) || null;

  const populatedCount = [
    nameEn || nameAr,
    activeIngredient || scientificName,
    manufacturer,
    dosageForm,
    strength,
  ].filter(Boolean).length;

  const hasAnyDetails = Boolean(
    nameEn ||
      nameAr ||
      scientificName ||
      activeIngredient ||
      manufacturer ||
      category ||
      route ||
      dosageForm ||
      strength ||
      packageSize,
  );

  const dataCompleteness = !hasAnyDetails
    ? "barcode_only"
    : populatedCount >= 3
      ? "complete"
      : "partial";

  return {
    nameEn,
    nameAr,
    scientificName,
    activeIngredient,
    manufacturer,
    category,
    route,
    dosageForm,
    strength,
    packageSize,
    unitsPerPackage,
    isStripBased,
    stripsPerPack,
    packagingType,
    hasAnyDetails,
    dataCompleteness,
  };
};

const tokenSet = (text) =>
  new Set(
    normalizeReferenceText(text)
      .split(/[^a-z0-9\u0600-\u06FF]+/i)
      .filter((t) => t.length >= 2),
  );

/**
 * Detects whether an incoming invoice medicine clearly conflicts with an existing
 * reference catalog record (so we NEVER silently merge two distinct medicines).
 */
export const detectMedicineIdentityConflict = (existingRecord, incomingMeta) => {
  if (!existingRecord || !incomingMeta) {
    return { conflict: false, reason: null };
  }

  const existingEn = normalizeReferenceText(existingRecord.nameEn);
  const existingAr = normalizeReferenceText(existingRecord.nameAr);
  const incomingEn = normalizeReferenceText(incomingMeta.nameEn);
  const incomingAr = normalizeReferenceText(incomingMeta.nameAr);

  // Barcode-only existing record or barcode-only incoming payload -> never a conflict
  if ((!existingEn && !existingAr) || (!incomingEn && !incomingAr)) {
    return { conflict: false, reason: null };
  }

  const namesCompatible = (a, b) => {
    if (!a || !b) return true;
    if (a === b || a.includes(b) || b.includes(a)) return true;
    const setA = tokenSet(a);
    const setB = tokenSet(b);
    if (!setA.size || !setB.size) return true;
    for (const tok of setA) {
      if (setB.has(tok)) return true;
    }
    return false;
  };

  if (existingEn && incomingEn && !namesCompatible(existingEn, incomingEn)) {
    return {
      conflict: true,
      reason: `Conflicting English name "${incomingMeta.nameEn}" vs existing "${existingRecord.nameEn}"`,
    };
  }
  if (existingAr && incomingAr && !namesCompatible(existingAr, incomingAr)) {
    return {
      conflict: true,
      reason: `Conflicting Arabic name "${incomingMeta.nameAr}" vs existing "${existingRecord.nameAr}"`,
    };
  }

  return { conflict: false, reason: null };
};

/**
 * Computes ONLY safe missing-field patches for an existing catalog record.
 * - Never overwrites any populated existing field.
 * - Never downgrades `verified` records or changes `source` / `referencePriceMinor`.
 */
export const buildMissingFieldPatch = (existingRecord, incomingMeta) => {
  const patch = {};
  const fillIfEmpty = (field, val) => {
    if (!val) return;
    const current = cleanStr(existingRecord?.[field] ?? "", 500);
    if (!current) {
      patch[field] = val;
    }
  };

  fillIfEmpty("nameEn", incomingMeta.nameEn);
  fillIfEmpty("nameAr", incomingMeta.nameAr);
  fillIfEmpty("scientificName", incomingMeta.scientificName);
  fillIfEmpty("activeIngredient", incomingMeta.activeIngredient);
  fillIfEmpty("manufacturer", incomingMeta.manufacturer);
  fillIfEmpty("category", incomingMeta.category);
  fillIfEmpty("route", incomingMeta.route);
  fillIfEmpty("dosageForm", incomingMeta.dosageForm);
  fillIfEmpty("strength", incomingMeta.strength);
  fillIfEmpty("packageSize", incomingMeta.packageSize);

  const effectiveName =
    patch.nameEn || existingRecord?.nameEn || patch.nameAr || existingRecord?.nameAr || "";
  if (effectiveName && !cleanStr(existingRecord?.normalizedName ?? "", 250)) {
    patch.normalizedName = normalizeReferenceText(effectiveName);
  }

  if (
    existingRecord?.verificationStatus === "incomplete" &&
    incomingMeta.hasAnyDetails
  ) {
    patch.verificationStatus = "pending";
    patch.dataCompleteness = incomingMeta.dataCompleteness;
  }

  return patch;
};

const findExistingCatalogByBarcode = async (normInfo) =>
  MedicineCatalogModel.findOne({
    $or: [
      { contributedUniqueBarcode: normInfo.normalized },
      { normalizedBarcode: normInfo.normalized },
      { barcode: { $in: normInfo.lookupCandidates } },
      { barcodes: { $in: normInfo.lookupCandidates } },
    ],
  })
    .select("-rawRecord")
    .lean();

/**
 * Atomically registers or synchronizes a single barcode into `MedicineCatalogModel`.
 * - Case A (exists): reuses existing record, fills ONLY missing fields, or flags conflict for review.
 * - Case B (missing): creates ONE new record (minimal `incomplete` if barcode-only, `pending` if metadata present).
 * - Handles concurrent `E11000` duplicate-key collisions by fetching and reusing the winning record.
 */
export const syncBarcodeToReferenceCatalog = async ({
  barcode,
  source = CATALOG_SYNC_SOURCES.MANUAL,
  medicine = null,
}) => {
  const normInfo = normalizeSyncBarcode(barcode);
  if (!normInfo) {
    return { action: "skipped_invalid", barcode: null, record: null };
  }

  const safeSource = ALLOWED_SOURCES.has(source)
    ? source
    : CATALOG_SYNC_SOURCES.MANUAL;
  const meta = extractSafeReferenceMetadata(medicine);
  const now = new Date();

  const handleExistingRecord = async (existing) => {
    const conflict = detectMedicineIdentityConflict(existing, meta);
    if (conflict.conflict) {
      const note = `[${safeSource}] ${conflict.reason}`;
      await MedicineCatalogModel.updateOne(
        { _id: existing._id },
        {
          $set: {
            conflictFlagged: true,
            lastSyncedAt: now,
            ...(existing.verificationStatus !== "verified"
              ? { verificationStatus: "conflict_review" }
              : {}),
          },
          $addToSet: { conflictNotes: note },
        },
      );
      return {
        action: "conflict_flagged",
        barcode: normInfo.normalized,
        record: { ...existing, conflictFlagged: true },
        conflictReason: conflict.reason,
      };
    }

    const patch = buildMissingFieldPatch(existing, meta);
    const missingNormalized = !existing.normalizedBarcode;
    const needsBarcodeArrayPush =
      !Array.isArray(existing.barcodes) ||
      !existing.barcodes.includes(normInfo.normalized);

    if (
      Object.keys(patch).length > 0 ||
      missingNormalized ||
      needsBarcodeArrayPush
    ) {
      const updateOp = {
        $set: {
          ...patch,
          ...(missingNormalized ? { normalizedBarcode: normInfo.normalized } : {}),
          lastSyncedAt: now,
        },
        ...(needsBarcodeArrayPush
          ? { $addToSet: { barcodes: normInfo.normalized } }
          : {}),
      };
      const updated = await MedicineCatalogModel.findByIdAndUpdate(
        existing._id,
        updateOp,
        { new: true },
      )
        .select("-rawRecord")
        .lean();
      return {
        action: Object.keys(patch).length > 0 ? "reused_enriched" : "reused",
        barcode: normInfo.normalized,
        record: updated ?? existing,
      };
    }

    return {
      action: "reused",
      barcode: normInfo.normalized,
      record: existing,
    };
  };

  // Case A: Check existing record first
  const existing = await findExistingCatalogByBarcode(normInfo);
  if (existing) {
    return handleExistingRecord(existing);
  }

  // Case B: Create new contributed reference record atomically
  let sourceId;
  try {
    sourceId = await nextSequence("medicine_catalog_contrib");
  } catch {
    sourceId = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  }

  const displayForNorm = meta.nameEn || meta.nameAr || "";
  const docPayload = {
    source: safeSource,
    sourceId,
    nameEn: meta.nameEn,
    nameAr: meta.nameAr,
    normalizedName: displayForNorm ? normalizeReferenceText(displayForNorm) : "",
    scientificName: meta.scientificName,
    activeIngredient: meta.activeIngredient,
    manufacturer: meta.manufacturer,
    category: meta.category,
    route: meta.route,
    dosageForm: meta.dosageForm,
    strength: meta.strength,
    packageSize: meta.packageSize,
    unitsPerPackage: meta.unitsPerPackage ?? 1,
    isStripBased: meta.isStripBased ?? false,
    stripsPerPack: meta.stripsPerPack ?? 1,
    ...(meta.packagingType ? { packagingType: meta.packagingType } : {}),
    // STRICT TENANT ISOLATION: NEVER store tenant prices as global reference prices
    referencePriceMinor: 0,
    oldReferencePriceMinor: 0,
    barcode: normInfo.normalized,
    normalizedBarcode: normInfo.normalized,
    contributedUniqueBarcode: normInfo.normalized,
    rawBarcode: normInfo.raw,
    barcodes: [normInfo.normalized],
    barcodeFormat: normInfo.format,
    barcodeValidSource: true,
    barcodeChecksumValid: normInfo.isValidChecksum,
    hasDuplicateBarcode: false,
    verificationStatus: meta.hasAnyDetails ? "pending" : "incomplete",
    dataCompleteness: meta.dataCompleteness,
    conflictFlagged: false,
    conflictNotes: [],
    lastSyncedAt: now,
    importedAt: now,
  };

  try {
    const created = await MedicineCatalogModel.create(docPayload);
    const plain = typeof created?.toObject === "function" ? created.toObject() : created;
    return {
      action: "created",
      barcode: normInfo.normalized,
      record: plain,
    };
  } catch (err) {
    // Concurrency safety: another request inserted the exact same barcode simultaneously
    if (err?.code === 11000) {
      const winner = await findExistingCatalogByBarcode(normInfo);
      if (winner) {
        return handleExistingRecord(winner);
      }
    }
    throw err;
  }
};

/**
 * Resilient, non-blocking batch synchronization for invoices and scan/medicine events.
 * - Deduplicates normalized barcodes within the batch.
 * - Retries transient failures once idempotently.
 * - Logs sanitized observability errors without exposing internals or blocking invoice completion.
 */
export const syncBarcodesForInvoiceSafe = async ({
  source = CATALOG_SYNC_SOURCES.MANUAL,
  entries = [],
  maxRetries = 1,
} = {}) => {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { synced: 0, failed: 0, results: [] };
  }

  // In unit tests without a live MongoDB connection and without a mocked MedicineCatalogModel,
  // avoid triggering Mongoose's 10s query buffering timeout while preserving full execution
  // in production, development, integration tests, and any test mocking MedicineCatalogModel.
  if (
    process.env.NODE_ENV === "test" &&
    mongoose.connection.readyState !== 1 &&
    MedicineCatalogModel.findOne === mongoose.Model.findOne
  ) {
    return { synced: 0, failed: 0, results: [], skippedNoDb: true };
  }

  // Deduplicate by normalized barcode (preferring entries that carry richer medicine metadata)
  const deduped = new Map();
  for (const entry of entries) {
    if (!entry?.barcode) continue;
    const norm = normalizeSyncBarcode(entry.barcode);
    if (!norm) continue;
    const prev = deduped.get(norm.normalized);
    if (!prev || (!prev.medicine && entry.medicine)) {
      deduped.set(norm.normalized, {
        barcode: entry.barcode,
        medicine: entry.medicine ?? null,
      });
    }
  }

  let synced = 0;
  let failed = 0;
  const results = [];

  for (const [normKey, item] of deduped.entries()) {
    let attempt = 0;
    let lastError = null;
    while (attempt <= maxRetries) {
      try {
        const res = await syncBarcodeToReferenceCatalog({
          barcode: item.barcode,
          source,
          medicine: item.medicine,
        });
        results.push(res);
        synced += 1;
        lastError = null;
        break;
      } catch (err) {
        lastError = err;
        attempt += 1;
      }
    }

    if (lastError) {
      failed += 1;
      console.error(
        JSON.stringify({
          level: "error",
          event: "barcode_catalog_sync_failed",
          source,
          barcodeLength: normKey.length,
          errorName: lastError?.name || "Error",
          errorCode: lastError?.code || null,
          errorMessage: lastError?.message || "Unknown sync error",
          timestamp: new Date().toISOString(),
        }),
      );
    }
  }

  return { synced, failed, results };
};
