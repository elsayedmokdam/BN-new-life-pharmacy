import {
  MedicineScopeEnum,
  MedicineStatusEnum,
  RoleEnum,
  isBranchScopedRole,
} from "../../common/enum/index.js";
import { escapeRegex } from "../../common/utils/index.js";
import {
  MedicineBarcodeModel,
  MedicineCatalogModel,
  MedicineModel,
  PharmacyStockModel,
  TenantMedicineSettingModel,
} from "../../DB/models/index.js";
import { assertBranchAccess } from "../../middleware/authorization.middleware.js";
import { normalizeCatalogReadRecord } from "../catalog/catalog.parser.js";
import { parseScannedBarcode } from "./barcode.parser.js";
import {
  classifyMedicinePackaging,
  decomposeStockUnits,
  resolveEffectiveStripPriceMinor,
} from "./packaging.util.js";

export const MIN_PARTIAL_BARCODE_LENGTH = 3;
export const MAX_PARTIAL_BARCODE_LIMIT = 20;

const ACTIVE_BARCODE_FILTER = { isActive: { $ne: false } };

/**
 * Normalizes a partial or complete barcode input and builds:
 * - `exactCandidates`: exact barcode/GTIN candidates (via existing `parseScannedBarcode`)
 * - `prefixCandidates`: normalized prefixes (including leading-zero GTIN-14 variant for digits)
 * - `prefixRegexes`: anchored `^prefix` regexes that utilize MongoDB B-tree IXSCAN range bounds
 */
export const buildBarcodePrefixCandidates = (rawInput) => {
  const raw = String(rawInput ?? "").trim();
  if (!raw) {
    return {
      raw: "",
      normalized: "",
      parsed: null,
      exactCandidates: [],
      prefixCandidates: [],
      prefixRegexes: [],
    };
  }

  const parsed = parseScannedBarcode(raw);
  const normalized = (parsed.barcode || raw).trim();
  const exactCandidates = [
    ...new Set([normalized, ...(parsed.lookupCandidates ?? [])].filter(Boolean)),
  ];

  const prefixSet = new Set();
  if (normalized.length >= MIN_PARTIAL_BARCODE_LENGTH) {
    prefixSet.add(normalized);
    // Support GTIN-14 (leading '0') <-> EAN-13 prefix equivalence
    if (/^\d{3,13}$/.test(normalized) && !normalized.startsWith("0")) {
      prefixSet.add(`0${normalized}`);
    } else if (/^0\d{3,13}$/.test(normalized)) {
      prefixSet.add(normalized.slice(1));
    }
  }

  const prefixCandidates = [...prefixSet];
  // Digit-only barcodes use case-sensitive anchored /^digits/ for optimal B-tree IXSCAN!
  const prefixRegexes = prefixCandidates.map((p) =>
    /^\d+$/.test(p)
      ? new RegExp(`^${escapeRegex(p)}`)
      : new RegExp(`^${escapeRegex(p)}`, "i"),
  );

  return {
    raw,
    normalized,
    parsed,
    exactCandidates,
    prefixCandidates,
    prefixRegexes,
  };
};

/**
 * Builds a MongoDB query clause matching `field` against exact candidates OR anchored prefix regexes.
 * Reusable across medicines, catalog, inventory, and sales return searches.
 */
export const buildBarcodeMatchClause = (field, rawInput) => {
  const { exactCandidates, prefixRegexes } = buildBarcodePrefixCandidates(rawInput);
  if (!prefixRegexes.length) {
    return exactCandidates.length ? { [field]: { $in: exactCandidates } } : null;
  }
  const clauses = [];
  if (exactCandidates.length) clauses.push({ [field]: { $in: exactCandidates } });
  for (const rx of prefixRegexes) {
    clauses.push({ [field]: rx });
  }
  return clauses.length === 1 ? clauses[0] : { $or: clauses };
};

/**
 * Pure ranking and deduplication engine for partial/exact barcode search results:
 * 1. Exact matches always rank ahead of prefix matches.
 * 2. Tenant/global pharmacy medicines rank ahead of reference catalog records.
 * 3. Multiple matched barcodes on the SAME medicine merge into one row with `matchedBarcodes`.
 * 4. Distinct reference catalog records sharing a duplicate barcode are ALL preserved.
 */
export const rankAndDeduplicateBarcodeResults = ({
  normalizedPrefix = "",
  exactCandidates = [],
  tenantItems = [],
  catalogItems = [],
  limit = 12,
}) => {
  const exactSet = new Set(exactCandidates.map((c) => c.toLowerCase()));
  const normLower = normalizedPrefix.toLowerCase();

  const isExact = (code) => {
    if (!code) return false;
    return exactSet.has(String(code).toLowerCase());
  };

  // Deduplicate tenant/global medicines by medicineId while preserving all matched barcodes
  const tenantMap = new Map();
  for (const item of tenantItems) {
    const key = String(item.medicineId);
    const code = String(item.matchedBarcode || "");
    const exact = isExact(code);
    const existing = tenantMap.get(key);
    if (!existing) {
      tenantMap.set(key, {
        ...item,
        matchType: exact ? "exact" : "prefix",
        matchedBarcode: code,
        matchedBarcodes: code ? [code] : [],
      });
    } else {
      if (code && !existing.matchedBarcodes.includes(code)) {
        existing.matchedBarcodes.push(code);
      }
      if (exact && existing.matchType !== "exact") {
        existing.matchType = "exact";
        existing.matchedBarcode = code;
      }
    }
  }

  // Keep distinct catalog items (never collapse duplicate catalog barcodes!)
  // Skip a catalog item only if its exact catalogRefId is already linked in tenantMap AND has same barcode
  const linkedCatalogIds = new Set(
    [...tenantMap.values()]
      .map((t) => (t.catalogRefId ? String(t.catalogRefId) : null))
      .filter(Boolean),
  );

  const catalogList = [];
  for (const cat of catalogItems) {
    if (cat.catalogRefId && linkedCatalogIds.has(String(cat.catalogRefId))) {
      continue;
    }
    const code = String(cat.matchedBarcode || "");
    catalogList.push({
      ...cat,
      matchType: isExact(code) ? "exact" : "prefix",
      matchedBarcode: code,
      matchedBarcodes: code ? [code] : [],
    });
  }

  const combined = [...tenantMap.values(), ...catalogList];

  combined.sort((a, b) => {
    // 1. Exact before prefix
    if (a.matchType !== b.matchType) {
      return a.matchType === "exact" ? -1 : 1;
    }
    // 2. Pharmacy (tenant/global) before reference catalog
    if (a.source !== b.source) {
      return a.source === "pharmacy" ? -1 : 1;
    }
    // 3. Direct prefix match on raw prefix before leading-zero variant
    const aStarts = a.matchedBarcode.toLowerCase().startsWith(normLower) ? 0 : 1;
    const bStarts = b.matchedBarcode.toLowerCase().startsWith(normLower) ? 0 : 1;
    if (aStarts !== bStarts) return aStarts - bStarts;
    // 4. Shorter barcode (closer to entered prefix) first
    if (a.matchedBarcode.length !== b.matchedBarcode.length) {
      return a.matchedBarcode.length - b.matchedBarcode.length;
    }
    // 5. Alphabetical brandName
    return String(a.brandName || "").localeCompare(String(b.brandName || ""));
  });

  const capped = combined.slice(0, Math.min(MAX_PARTIAL_BARCODE_LIMIT, Math.max(1, limit)));
  const exactCount = capped.filter((r) => r.matchType === "exact").length;
  const prefixCount = capped.filter((r) => r.matchType === "prefix").length;

  return { results: capped, exactCount, prefixCount };
};

const catalogFilterForUser = (user) => {
  if (user.role === RoleEnum.SUPER_ADMIN) {
    return { scope: MedicineScopeEnum.GLOBAL, ownerId: null };
  }
  return {
    $or: [
      { scope: MedicineScopeEnum.GLOBAL, ownerId: null },
      { scope: MedicineScopeEnum.TENANT, ownerId: user.ownerId },
    ],
  };
};

const barcodeScopeFilterForUser = (user) => {
  if (user.role === RoleEnum.SUPER_ADMIN) return { ownerId: null };
  return { $or: [{ ownerId: null }, { ownerId: user.ownerId }] };
};

/**
 * Unified Partial & Exact Barcode Search Service (Tenant + Branch Isolated).
 * Powers Purchases, POS/Sales Invoice, Medicine Management, Sales Returns, and Reference Catalog.
 */
export const searchBarcodesByPrefix = async (
  { q, branchId, includeCatalog = false, limit = 12 },
  user,
) => {
  const cleanLimit = Math.min(
    MAX_PARTIAL_BARCODE_LIMIT,
    Math.max(1, parseInt(String(limit ?? 12), 10) || 12),
  );
  const info = buildBarcodePrefixCandidates(q);

  if (info.normalized.length < MIN_PARTIAL_BARCODE_LENGTH) {
    return {
      query: info.raw,
      normalizedPrefix: info.normalized,
      minLength: MIN_PARTIAL_BARCODE_LENGTH,
      exactCount: 0,
      prefixCount: 0,
      results: [],
    };
  }

  if (branchId && user.role !== RoleEnum.SUPER_ADMIN) {
    await assertBranchAccess(user, branchId, { requireActive: false });
  }

  const primaryClause = buildBarcodeMatchClause("barcode", q);
  const altClause = buildBarcodeMatchClause("barcode", q);
  const catalogNormalizedClause = buildBarcodeMatchClause("normalizedBarcode", q);
  const catalogBarcodesClause = buildBarcodeMatchClause("barcodes", q);
  const fetchCap = Math.min(40, cleanLimit * 3);

  const [primaryMeds, altRecords, catalogDocs] = await Promise.all([
    primaryClause
      ? MedicineModel.find({
          ...catalogFilterForUser(user),
          status: MedicineStatusEnum.ACTIVE,
          ...primaryClause,
        })
          .select(
            "scope ownerId brandName brandNameAr genericName barcode manufacturer activeIngredient concentration dosageForm packageSize unitOfMeasurement isStripBased stripsPerPack packagingType catalogRefId defaultPurchasePriceMinor defaultSellingPriceMinor defaultStripSellingPriceMinor",
          )
          .limit(fetchCap)
          .lean()
      : [],
    altClause
      ? MedicineBarcodeModel.find({
          ...ACTIVE_BARCODE_FILTER,
          ...barcodeScopeFilterForUser(user),
          ...altClause,
        })
          .select("medicineId barcode packageUnit conversionFactor barcodeType")
          .limit(fetchCap)
          .lean()
      : [],
    includeCatalog && primaryClause
      ? MedicineCatalogModel.find({
          $or: [primaryClause, ...(catalogNormalizedClause ? [catalogNormalizedClause] : []), ...(catalogBarcodesClause ? [catalogBarcodesClause] : [])],
        })
          .select(
            "sourceId nameEn nameAr activeIngredient manufacturer dosageForm strength unitsPerPackage isStripBased stripsPerPack packagingType referencePriceMinor barcode normalizedBarcode rawBarcode barcodes hasDuplicateBarcode name arabic active company price oldprice units description uses",
          )
          .limit(fetchCap)
          .lean()
      : [],
  ]);

  // Fetch any medicines matched solely via alternative barcodes
  const primaryIdSet = new Set(primaryMeds.map((m) => String(m._id)));
  const missingAltMedIds = [
    ...new Set(
      altRecords
        .map((r) => String(r.medicineId))
        .filter((id) => !primaryIdSet.has(id)),
    ),
  ];

  const extraMeds = missingAltMedIds.length
    ? await MedicineModel.find({
        _id: { $in: missingAltMedIds },
        ...catalogFilterForUser(user),
        status: MedicineStatusEnum.ACTIVE,
      })
        .select(
          "scope ownerId brandName brandNameAr genericName barcode manufacturer activeIngredient concentration dosageForm packageSize unitOfMeasurement isStripBased stripsPerPack packagingType catalogRefId defaultPurchasePriceMinor defaultSellingPriceMinor defaultStripSellingPriceMinor",
        )
        .lean()
    : [];

  const allMedsMap = new Map(
    [...primaryMeds, ...extraMeds].map((m) => [String(m._id), m]),
  );
  const allMedIds = [...allMedsMap.values()].map((m) => m._id);

  const [tenantSettings, branchStocks] = await Promise.all([
    user.ownerId && allMedIds.length
      ? TenantMedicineSettingModel.find({
          ownerId: user.ownerId,
          medicineId: { $in: allMedIds },
        }).lean()
      : [],
    branchId && user.ownerId && allMedIds.length
      ? PharmacyStockModel.find({
          ownerId: user.ownerId,
          branchId,
          medicineId: { $in: allMedIds },
        }).lean()
      : [],
  ]);

  const tsMap = new Map(tenantSettings.map((t) => [String(t.medicineId), t]));
  const stockMap = new Map(branchStocks.map((s) => [String(s.medicineId), s]));

  const formatTenantRow = (med, matchedBarcode, altRec = null) => {
    const idStr = String(med._id);
    const ts = tsMap.get(idStr);
    const st = stockMap.get(idStr);
    const isStripBased = Boolean(med.isStripBased);
    const stripsPerPack = isStripBased ? Math.max(2, med.stripsPerPack ?? 2) : 1;
    const packPriceMinor =
      st?.sellingPriceMinor ?? ts?.sellingPriceMinor ?? med.defaultSellingPriceMinor ?? 0;
    const stripPriceMinor = resolveEffectiveStripPriceMinor({
      packSellingPriceMinor: packPriceMinor,
      stripsPerPack,
      branchStripPriceMinor: st?.stripSellingPriceMinor ?? null,
      tenantStripPriceMinor: ts?.stripSellingPriceMinor ?? null,
      medStripPriceMinor: med.defaultStripSellingPriceMinor ?? null,
    });
    const avail = st?.availableQuantity ?? 0;
    const breakdown = decomposeStockUnits(avail, stripsPerPack, isStripBased);

    const row = {
      source: "pharmacy",
      medicineId: idStr,
      catalogRefId: med.catalogRefId ? String(med.catalogRefId) : null,
      brandName: med.brandName,
      brandNameAr: med.brandNameAr || "",
      genericName: med.genericName || "",
      manufacturer: med.manufacturer || "",
      activeIngredient: med.activeIngredient || "",
      dosageForm: med.dosageForm || "",
      concentration: med.concentration || "",
      packageSize: med.packageSize || "",
      unitOfMeasurement: altRec?.packageUnit || med.unitOfMeasurement || "box",
      isStripBased,
      stripsPerPack,
      packagingType: med.packagingType || "whole_pack",
      matchedBarcode,
      sellingPriceMinor: packPriceMinor,
      stripSellingPriceMinor: stripPriceMinor,
      hasDuplicateBarcode: false,
      ...(branchId
        ? {
            availableQuantity: avail,
            availableCompletePacks: breakdown.completePacks,
            availableLooseStrips: breakdown.looseStrips,
            stockStatus: st?.stockStatus ?? "out_of_stock",
          }
        : {}),
    };
    if (!isBranchScopedRole(user.role)) {
      row.purchasePriceMinor =
        ts?.defaultPurchasePriceMinor ?? med.defaultPurchasePriceMinor ?? 0;
    }
    return row;
  };

  const tenantItems = [];
  for (const med of primaryMeds) {
    tenantItems.push(formatTenantRow(med, med.barcode || ""));
  }
  for (const alt of altRecords) {
    const med = allMedsMap.get(String(alt.medicineId));
    if (!med) continue;
    tenantItems.push(formatTenantRow(med, alt.barcode, alt));
  }

  const catalogItems = catalogDocs.map((raw) => {
    const c = normalizeCatalogReadRecord(raw);
    // Choose the best matching barcode from primary `barcode` or `barcodes[]`
    const allCodes = [c.barcode, c.normalizedBarcode, ...(c.barcodes ?? [])].filter(Boolean);
    const bestCode =
      allCodes.find((b) => info.exactCandidates.includes(b)) ||
      allCodes.find((b) => info.prefixRegexes.some((rx) => rx.test(b))) ||
      c.barcode ||
      "";
    const pkg =
      c.packagingType && c.stripsPerPack !== undefined && c.isStripBased !== undefined
        ? {
            isStripBased: Boolean(c.isStripBased),
            stripsPerPack: c.stripsPerPack,
            packagingType: c.packagingType,
          }
        : classifyMedicinePackaging({
            nameEn: c.nameEn,
            nameAr: c.nameAr,
            dosageForm: c.dosageForm,
            units: c.unitsPerPackage ?? 1,
          });
    return {
      source: "catalog",
      medicineId: null,
      catalogRefId: String(c._id),
      brandName: c.nameEn,
      brandNameAr: c.nameAr || "",
      genericName: "",
      manufacturer: c.manufacturer || "",
      activeIngredient: c.activeIngredient || "",
      dosageForm: c.dosageForm || "",
      concentration: c.strength || "",
      packageSize: c.unitsPerPackage > 1 ? `${c.unitsPerPackage}` : "",
      unitOfMeasurement: "box",
      isStripBased: pkg.isStripBased,
      stripsPerPack: pkg.stripsPerPack,
      packagingType: pkg.packagingType,
      matchedBarcode: bestCode,
      sellingPriceMinor: c.referencePriceMinor ?? 0,
      stripSellingPriceMinor: resolveEffectiveStripPriceMinor({
        packSellingPriceMinor: c.referencePriceMinor ?? 0,
        stripsPerPack: pkg.stripsPerPack,
      }),
      hasDuplicateBarcode: Boolean(c.hasDuplicateBarcode),
    };
  });

  const ranked = rankAndDeduplicateBarcodeResults({
    normalizedPrefix: info.normalized,
    exactCandidates: info.exactCandidates,
    tenantItems,
    catalogItems,
    limit: cleanLimit,
  });

  return {
    query: info.raw,
    normalizedPrefix: info.normalized,
    minLength: MIN_PARTIAL_BARCODE_LENGTH,
    exactCount: ranked.exactCount,
    prefixCount: ranked.prefixCount,
    results: ranked.results,
  };
};
