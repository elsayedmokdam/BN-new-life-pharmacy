import {
  ActivityActionEnum,
  BarcodeSourceEnum,
  BarcodeTypeEnum,
  BatchStatusEnum,
  MedicineDataSourceEnum,
  MedicineRegistrationStatusEnum,
  MedicineScopeEnum,
  MedicineStatusEnum,
  MedicineVerificationStatusEnum,
  RoleEnum,
  isBranchScopedRole,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { runInTransaction } from "../../common/services/db.transaction.js";
import {
  buildMeta,
  buildMultiFieldTextClause,
  escapeRegex,
  parsePagination,
  toObjectId,
} from "../../common/utils/index.js";
import {
  MedicineBarcodeModel,
  MedicineModel,
  PharmacyStockModel,
  StockBatchModel,
  TenantMedicineSettingModel,
} from "../../DB/models/index.js";
import { assertBranchAccess } from "../../middleware/authorization.middleware.js";
import {
  evaluateNearExpiry,
  previewFefoBatches,
  startOfTodayUtc,
} from "../accounting/fefo.service.js";
import { classifyDiscountRank } from "../accounting/medicineRank.calc.js";
import { getTenantSettings } from "../settings/settings.service.js";
import { parseScannedBarcode } from "./barcode.parser.js";
import { buildBarcodeMatchClause } from "./barcodeSearch.service.js";
import {
  buildDosageFormFilterRegex,
  normalizeDosageForm,
} from "./dosageForm.util.js";
import {
  classifyMedicinePackaging,
  decomposeStockUnits,
  normalizePackagingInput,
  resolveEffectiveStripPriceMinor,
} from "./packaging.util.js";
import {
  canOverwriteExistingMedicine,
  normalizeImportRow,
  parseCatalogImportBuffer,
} from "./catalog.importer.js";
import { lookupExternalBarcodeSuggestions } from "./externalBarcode.provider.js";
import {
  CATALOG_SYNC_SOURCES,
  syncBarcodesForInvoiceSafe,
} from "../catalog/barcodeSync.service.js";

const ACTIVE_BARCODE_FILTER = { isActive: { $ne: false } };

const catalogFilterForUser = (user) => {
  if (user.role === RoleEnum.SUPER_ADMIN) {
    return { scope: MedicineScopeEnum.GLOBAL, ownerId: null };
  }
  // Hybrid catalog (UD-02): global shared medicines + tenant's own custom medicines
  return {
    $or: [
      { scope: MedicineScopeEnum.GLOBAL, ownerId: null },
      { scope: MedicineScopeEnum.TENANT, ownerId: user.ownerId },
    ],
  };
};

const barcodeScopeFilterForUser = (user) =>
  user.role === RoleEnum.SUPER_ADMIN
    ? { ownerId: null }
    : { $or: [{ ownerId: null }, { ownerId: user.ownerId }] };

export const normalizeBarcodeOrThrow = (rawBarcode) => {
  const parsed = parseScannedBarcode(rawBarcode);
  if (
    !parsed.barcode ||
    parsed.barcode.length < 3 ||
    parsed.barcode.length > 64
  ) {
    throw BadRequestException({
      message: parsed.errors[0] || "Invalid barcode format",
    });
  }
  return parsed;
};

const serializeBarcodeRecord = (b) => ({
  _id: b._id,
  barcode: b.barcode,
  format: b.format ?? "code128",
  barcodeType: b.barcodeType ?? BarcodeTypeEnum.PACKAGE,
  packageUnit: b.packageUnit ?? "box",
  conversionFactor: b.conversionFactor ?? 1,
  source: b.source ?? BarcodeSourceEnum.MANUAL,
  isVerified: b.isVerified ?? true,
  isActive: b.isActive ?? true,
  scope: b.ownerId ? MedicineScopeEnum.TENANT : MedicineScopeEnum.GLOBAL,
  createdAt: b.createdAt,
  updatedAt: b.updatedAt,
});

const serializeMedicine = (
  med,
  { role, tenantSetting, barcodes = [], barcodeRecords = [], rankInfo = null } = {},
) => {
  const sellingPriceMinor =
    tenantSetting?.sellingPriceMinor ?? med.defaultSellingPriceMinor ?? 0;
  const isStripBased = Boolean(med.isStripBased);
  const stripsPerPack = isStripBased ? Math.max(2, med.stripsPerPack ?? 1) : 1;
  const stripSellingPriceMinor = resolveEffectiveStripPriceMinor({
    packSellingPriceMinor: sellingPriceMinor,
    stripsPerPack,
    tenantStripPriceMinor: tenantSetting?.stripSellingPriceMinor ?? null,
    medStripPriceMinor: med.defaultStripSellingPriceMinor ?? null,
  });
  const purchasePriceMinor =
    tenantSetting?.defaultPurchasePriceMinor ??
    med.defaultPurchasePriceMinor ??
    0;

  const base = {
    _id: med._id,
    scope: med.scope,
    catalogRefId: med.catalogRefId ?? null,
    brandName: med.brandName,
    brandNameAr: med.brandNameAr,
    genericName: med.genericName,
    alternativeNames: med.alternativeNames ?? [],
    barcode: med.barcode,
    alternativeBarcodes: barcodes,
    barcodes: barcodeRecords,
    manufacturer: med.manufacturer,
    activeIngredient: med.activeIngredient,
    concentration: med.concentration,
    dosageForm: med.dosageForm,
    legacyDosageForm: med.legacyDosageForm ?? null,
    dosageFormReviewRequired: Boolean(med.dosageFormReviewRequired),
    packageSize: med.packageSize,
    unitOfMeasurement: med.unitOfMeasurement,
    isStripBased,
    stripsPerPack,
    unitsPerStrip: med.unitsPerStrip ?? null,
    packagingType: med.packagingType ?? (isStripBased ? "strip_pack" : "whole_pack"),
    imageUrl: med.imageUrl,
    registrationNumber: med.registrationNumber,
    registrationStatus: med.registrationStatus ?? MedicineRegistrationStatusEnum.UNKNOWN,
    dataSource: med.dataSource ?? MedicineDataSourceEnum.MANUAL,
    verificationStatus:
      med.verificationStatus ?? MedicineVerificationStatusEnum.VERIFIED,
    sourceRecordId: med.sourceRecordId,
    importedAt: med.importedAt,
    verifiedAt: med.verifiedAt,
    defaultSellingPriceMinor: sellingPriceMinor,
    defaultStripSellingPriceMinor:
      tenantSetting?.stripSellingPriceMinor ??
      med.defaultStripSellingPriceMinor ??
      null,
    stripSellingPriceMinor,
    minStockThreshold: tenantSetting?.minStockThreshold ?? null,
    status: med.status,
    createdAt: med.createdAt,
    updatedAt: med.updatedAt,
  };

  // Staff NEVER see purchase prices or medicine discount rank (BR-06 / Section 7.4)
  if (!isBranchScopedRole(role)) {
    base.defaultPurchasePriceMinor = purchasePriceMinor;
  }
  if (role === RoleEnum.OWNER) {
    base.discountRank = rankInfo?.rank ?? null;
    base.effectiveDiscountPctBps = rankInfo?.discountPctBps ?? null;
  }
  return base;
};

const enrichMedicines = async (meds, user) => {
  if (!meds.length) return [];
  const ids = meds.map((m) => m._id);
  const isOwner = user.role === RoleEnum.OWNER && Boolean(user.ownerId);

  const [barcodes, tenantSettings, activeStockRanks, fallbackBatchRanks] =
    await Promise.all([
      MedicineBarcodeModel.find({
        medicineId: { $in: ids },
        ...ACTIVE_BARCODE_FILTER,
        ...(user.ownerId
          ? { $or: [{ ownerId: null }, { ownerId: user.ownerId }] }
          : { ownerId: null }),
      })
        .sort({ createdAt: 1 })
        .lean(),
      user.ownerId
        ? TenantMedicineSettingModel.find({
            ownerId: user.ownerId,
            medicineId: { $in: ids },
          }).lean()
        : [],
      isOwner
        ? PharmacyStockModel.aggregate([
            {
              $match: {
                ownerId: toObjectId(user.ownerId),
                medicineId: { $in: ids },
                availableQuantity: { $gt: 0 },
                activeWeightedDiscountPctBps: { $ne: null },
              },
            },
            {
              $group: {
                _id: "$medicineId",
                weightedNum: {
                  $sum: {
                    $multiply: [
                      "$availableQuantity",
                      "$activeWeightedDiscountPctBps",
                    ],
                  },
                },
                totalQty: { $sum: "$availableQuantity" },
              },
            },
          ])
        : [],
      isOwner
        ? StockBatchModel.aggregate([
            {
              $match: {
                ownerId: toObjectId(user.ownerId),
                medicineId: { $in: ids },
                purchaseDiscountPctBps: { $ne: null },
              },
            },
            { $sort: { createdAt: -1 } },
            {
              $group: {
                _id: "$medicineId",
                discountPctBps: { $first: "$purchaseDiscountPctBps" },
                rank: { $first: "$purchaseDiscountRank" },
              },
            },
          ])
        : [],
    ]);

  const bStrMap = new Map();
  const bRecMap = new Map();
  for (const b of barcodes) {
    const k = String(b.medicineId);
    const list = bStrMap.get(k) ?? [];
    list.push(b.barcode);
    bStrMap.set(k, list);

    const recList = bRecMap.get(k) ?? [];
    recList.push(serializeBarcodeRecord(b));
    bRecMap.set(k, recList);
  }
  const tsMap = new Map(tenantSettings.map((t) => [String(t.medicineId), t]));

  const rankMap = new Map();
  for (const fb of fallbackBatchRanks) {
    rankMap.set(String(fb._id), {
      discountPctBps: fb.discountPctBps,
      rank: fb.rank ?? classifyDiscountRank(fb.discountPctBps),
    });
  }
  for (const row of activeStockRanks) {
    if (row.totalQty > 0) {
      const avgBps = Math.round(row.weightedNum / row.totalQty);
      rankMap.set(String(row._id), {
        discountPctBps: avgBps,
        rank: classifyDiscountRank(avgBps),
      });
    }
  }

  return meds.map((m) =>
    serializeMedicine(m, {
      role: user.role,
      tenantSetting: tsMap.get(String(m._id)),
      barcodes: bStrMap.get(String(m._id)) ?? [],
      barcodeRecords: bRecMap.get(String(m._id)) ?? [],
      rankInfo: isOwner ? (rankMap.get(String(m._id)) ?? null) : null,
    }),
  );
};

export const listMedicines = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["brandName", "genericName", "createdAt", "defaultSellingPriceMinor"],
    defaultSort: "brandName:asc",
    maxLimit: 100,
  });

  const filter = { ...catalogFilterForUser(user) };
  if (query.status) filter.status = query.status;
  else filter.status = MedicineStatusEnum.ACTIVE;
  if (query.verificationStatus) {
    filter.verificationStatus = query.verificationStatus;
  }
  if (query.dataSource) {
    filter.dataSource = query.dataSource;
  }
  if (query.dosageForm) {
    const formRx = buildDosageFormFilterRegex(query.dosageForm);
    if (formRx) filter.dosageForm = formRx;
  }

  if (query.barcode) {
    const bcClause = buildBarcodeMatchClause("barcode", query.barcode);
    const alt = bcClause
      ? await MedicineBarcodeModel.find({
          ...bcClause,
          ...ACTIVE_BARCODE_FILTER,
          ...barcodeScopeFilterForUser(user),
        })
          .select("medicineId")
          .limit(100)
          .lean()
      : [];
    filter.$and = [
      {
        $or: [
          ...(bcClause ? [bcClause] : []),
          ...(alt.length ? [{ _id: { $in: alt.map((a) => a.medicineId) } }] : []),
        ],
      },
    ];
  } else if (query.search) {
    const s = query.search.trim();
    const textClause = buildMultiFieldTextClause(s, [
      "brandName",
      "brandNameAr",
      "genericName",
      "alternativeNames",
      "activeIngredient",
      "concentration",
      "registrationNumber",
    ]);
    const bcClause = buildBarcodeMatchClause("barcode", s);
    const alt = bcClause
      ? await MedicineBarcodeModel.find({
          ...bcClause,
          ...ACTIVE_BARCODE_FILTER,
          ...barcodeScopeFilterForUser(user),
        })
          .select("medicineId")
          .limit(100)
          .lean()
      : [];
    const orClauses = [
      ...(textClause ? [textClause] : []),
      ...(bcClause ? [bcClause] : []),
      ...(alt.length ? [{ _id: { $in: alt.map((a) => a.medicineId) } }] : []),
    ];
    if (orClauses.length) {
      filter.$and = [{ $or: orClauses }];
    }
  }

  const [rows, total] = await Promise.all([
    MedicineModel.find(filter).sort(p.sort).skip(p.skip).limit(p.limit).lean(),
    MedicineModel.countDocuments(filter),
  ]);

  const data = await enrichMedicines(rows, user);
  return { count: data.length, data, meta: buildMeta({ ...p, total }) };
};

/** High-speed POS & barcode scanner lookup (target <= 1.5s). */
export const lookupMedicines = async (query, user) => {
  const limit = Math.min(30, Math.max(1, parseInt(query.limit ?? "15", 10) || 15));
  if (query.branchId) {
    await assertBranchAccess(user, query.branchId, { requireActive: false });
  }

  const includeArchived =
    query.includeArchived === true || query.includeArchived === "true";

  const filter = {
    ...catalogFilterForUser(user),
    ...(includeArchived ? {} : { status: MedicineStatusEnum.ACTIVE }),
  };

  if (query.barcode) {
    const bcClause = buildBarcodeMatchClause("barcode", query.barcode);
    const alt = bcClause
      ? await MedicineBarcodeModel.find({
          ...bcClause,
          ...ACTIVE_BARCODE_FILTER,
          ...barcodeScopeFilterForUser(user),
        })
          .select("medicineId")
          .limit(50)
          .lean()
      : [];
    filter.$and = [
      {
        $or: [
          ...(bcClause ? [bcClause] : []),
          ...(alt.length ? [{ _id: { $in: alt.map((a) => a.medicineId) } }] : []),
        ],
      },
    ];
  } else if (query.q) {
    const s = query.q.trim();
    const textClause = buildMultiFieldTextClause(s, [
      "brandName",
      "brandNameAr",
      "genericName",
      "alternativeNames",
      "activeIngredient",
      "concentration",
    ]);
    const bcClause = buildBarcodeMatchClause("barcode", s);
    const alt = bcClause
      ? await MedicineBarcodeModel.find({
          ...bcClause,
          ...ACTIVE_BARCODE_FILTER,
          ...barcodeScopeFilterForUser(user),
        })
          .select("medicineId")
          .limit(50)
          .lean()
      : [];
    const orClauses = [
      ...(bcClause ? [bcClause] : []),
      ...(textClause ? [textClause] : []),
      ...(alt.length ? [{ _id: { $in: alt.map((a) => a.medicineId) } }] : []),
    ];
    if (orClauses.length) {
      filter.$and = [{ $or: orClauses }];
    }
  }

  const meds = await MedicineModel.find(filter)
    .sort({ brandName: 1 })
    .limit(limit)
    .lean();
  const enriched = await enrichMedicines(meds, user);

  if (!query.branchId || !enriched.length) return enriched;

  const medIds = enriched.map((m) => m._id);
  const [settings, stockRows] = await Promise.all([
    getTenantSettings(user.ownerId),
    PharmacyStockModel.find({
      ownerId: user.ownerId,
      branchId: query.branchId,
      medicineId: { $in: medIds },
    }).lean(),
  ]);

  const todayStart = startOfTodayUtc(settings.timezone);
  const eligibleBatchRows = await StockBatchModel.find({
    ownerId: user.ownerId,
    branchId: query.branchId,
    medicineId: { $in: medIds },
    status: BatchStatusEnum.ACTIVE,
    remainingQuantity: { $gt: 0 },
    expiryDate: { $gt: todayStart },
  })
    .select("_id medicineId batchNumber expiryDate remainingQuantity")
    .sort({ expiryDate: 1, createdAt: 1, _id: 1 })
    .lean();

  const batchMap = new Map();
  for (const b of eligibleBatchRows) {
    const key = String(b.medicineId);
    const list = batchMap.get(key) ?? [];
    if (list.length < 6) list.push(b);
    batchMap.set(key, list);
  }

  const nearExpiryThreshold =
    settings.posNearExpiryAlertDays ??
    (Array.isArray(settings.expiryAlertDays) && settings.expiryAlertDays.length
      ? Math.max(...settings.expiryAlertDays)
      : 90);
  const sMap = new Map(stockRows.map((s) => [String(s.medicineId), s]));

  const results = enriched.map((m) => {
    const st = sMap.get(String(m._id));
    const medBatches = batchMap.get(String(m._id)) ?? [];
    const nearExpiry = evaluateNearExpiry(
      medBatches,
      nearExpiryThreshold,
      settings.timezone,
    );
    const packPrice = st?.sellingPriceMinor || m.defaultSellingPriceMinor || 0;
    const stripPrice = resolveEffectiveStripPriceMinor({
      packSellingPriceMinor: packPrice,
      stripsPerPack: m.stripsPerPack,
      branchStripPriceMinor: st?.stripSellingPriceMinor ?? null,
      medStripPriceMinor: m.defaultStripSellingPriceMinor ?? null,
    });
    const avail = st?.availableQuantity ?? 0;
    const breakdown = decomposeStockUnits(avail, m.stripsPerPack, m.isStripBased);
    return {
      ...m,
      sellingPriceMinor: packPrice,
      stripSellingPriceMinor: stripPrice,
      availableQuantity: avail,
      availableCompletePacks: breakdown.completePacks,
      availableLooseStrips: breakdown.looseStrips,
      nearestExpiryDate:
        nearExpiry.nearestEligibleBatch?.expiryDate ?? st?.nearestExpiryDate ?? null,
      nearestEligibleBatch: nearExpiry.nearestEligibleBatch,
      daysUntilExpiry: nearExpiry.daysUntilExpiry,
      isNearExpiry: nearExpiry.isNearExpiry,
      nearExpiryThresholdDays: nearExpiry.nearExpiryThresholdDays,
      eligibleBatches: nearExpiry.eligibleBatches,
      stockStatus: st?.stockStatus ?? "out_of_stock",
    };
  });

  // Prioritize medicines with available near-expiry eligible batches first (FEFO awareness)
  return results.sort((a, b) => {
    const aAvail = (a.availableQuantity ?? 0) > 0 ? 1 : 0;
    const bAvail = (b.availableQuantity ?? 0) > 0 ? 1 : 0;
    if (aAvail !== bAvail) return bAvail - aAvail;
    if (a.isNearExpiry !== b.isNearExpiry) return a.isNearExpiry ? -1 : 1;
    if (a.isNearExpiry && b.isNearExpiry) {
      return (a.daysUntilExpiry ?? 9999) - (b.daysUntilExpiry ?? 9999);
    }
    return String(a.brandName ?? "").localeCompare(String(b.brandName ?? ""));
  });
};

/**
 * Unified barcode identification service (used by GET /medicines/barcode/:code,
 * POST /medicines/scan-barcode, and POST /sales/pos/scan).
 *
 * - Normalizes & validates 1D + 2D GS1 barcodes
 * - Resolves tenant-scoped & global catalog medicines + barcode metadata (packageUnit, conversionFactor)
 * - Optionally includes read-only branch stock & FEFO eligible batch preview
 * - Optionally queries external provider adapter ONLY when not found locally
 * - NEVER mutates inventory or auto-creates medicines
 */
export const identifyMedicineByBarcode = async (
  rawBarcode,
  user,
  { branchId, includeExternal = true } = {},
) => {
  const parsed = normalizeBarcodeOrThrow(rawBarcode);
  const candidates = parsed.lookupCandidates;

  if (branchId) {
    if (user.role === RoleEnum.SUPER_ADMIN) {
      throw ForbiddenException({
        message: "Super Admin cannot query branch-level inventory",
      });
    }
    await assertBranchAccess(user, branchId, { requireActive: false });
  }

  // 1. Search active barcode assignments (prioritize tenant-specific over global)
  const altRecords = await MedicineBarcodeModel.find({
    barcode: { $in: candidates },
    ...ACTIVE_BARCODE_FILTER,
    ...barcodeScopeFilterForUser(user),
  }).lean();

  const matchedAlt =
    altRecords.find((r) => user.ownerId && String(r.ownerId) === String(user.ownerId)) ??
    altRecords[0] ??
    null;

  // 2. Search matching medicine within caller's catalog (active OR archived so duplicates are detected)
  let med = null;
  if (matchedAlt) {
    med = await MedicineModel.findOne({
      _id: matchedAlt.medicineId,
      ...catalogFilterForUser(user),
    }).lean();
  }
  if (!med) {
    // Prioritize tenant custom medicine over global if both somehow existed
    const primaryMatches = await MedicineModel.find({
      ...catalogFilterForUser(user),
      barcode: { $in: candidates },
    }).lean();
    med =
      primaryMatches.find((m) => m.scope === MedicineScopeEnum.TENANT) ??
      primaryMatches[0] ??
      null;
  }

  const publicParsed = {
    raw: parsed.raw,
    normalized: parsed.normalized,
    barcode: parsed.barcode,
    gtin: parsed.gtin,
    isValidChecksum: parsed.isValidChecksum,
    batchNumber: parsed.batchNumber,
    expiryDate: parsed.expiryDate,
    isExpired: parsed.isExpired,
    serialNumber: parsed.serialNumber,
    format: parsed.format,
    isGs1: parsed.isGs1,
    warnings: parsed.warnings,
    errors: parsed.errors,
  };

  if (!med) {
    const externalSuggestions = includeExternal
      ? await lookupExternalBarcodeSuggestions(parsed.barcode)
      : [];
    return {
      exists: false,
      parsed: publicParsed,
      medicine: null,
      barcodeRecord: null,
      packageUnit: null,
      conversionFactor: 1,
      branchStock: null,
      fefoBatches: null,
      externalSuggestions,
    };
  }

  const [enriched] = await enrichMedicines([med], user);
  const barcodeRecord = matchedAlt
    ? serializeBarcodeRecord(matchedAlt)
    : {
        _id: null,
        barcode: med.barcode,
        format: parsed.format,
        barcodeType: BarcodeTypeEnum.PRIMARY,
        packageUnit: med.unitOfMeasurement || "box",
        conversionFactor: 1,
        source: BarcodeSourceEnum.MANUAL,
        isVerified: true,
        isActive: true,
        scope: med.scope,
      };

  const isStripBased = Boolean(enriched.isStripBased);
  const stripsPerPack = isStripBased ? Math.max(2, enriched.stripsPerPack || 1) : 1;
  const isStripBarcode = barcodeRecord.barcodeType === BarcodeTypeEnum.STRIP;
  const defaultSaleUnit = isStripBased && isStripBarcode ? "strip" : "pack";
  const packageUnit = isStripBarcode
    ? "strip"
    : barcodeRecord.packageUnit || med.unitOfMeasurement || "box";
  const conversionFactor = isStripBased
    ? isStripBarcode
      ? 1
      : stripsPerPack
    : barcodeRecord.conversionFactor || 1;

  let branchStock = null;
  let fefoBatches = null;
  if (branchId && user.ownerId) {
    const [settings, stockRow] = await Promise.all([
      getTenantSettings(user.ownerId),
      PharmacyStockModel.findOne({
        ownerId: user.ownerId,
        branchId,
        medicineId: med._id,
      }).lean(),
    ]);
    const fefo = await previewFefoBatches({
      ownerId: user.ownerId,
      branchId: toObjectId(branchId),
      medicineId: med._id,
      requestedQty: conversionFactor,
      timezone: settings.timezone,
    });
    const packSellingPriceMinor =
      stockRow?.sellingPriceMinor || enriched.defaultSellingPriceMinor || 0;
    const stripSellingPriceMinor = resolveEffectiveStripPriceMinor({
      packSellingPriceMinor,
      stripsPerPack,
      branchStripPriceMinor: stockRow?.stripSellingPriceMinor ?? null,
      medStripPriceMinor: enriched.defaultStripSellingPriceMinor ?? null,
    });
    const breakdown = decomposeStockUnits(
      fefo.availableQuantity,
      stripsPerPack,
      isStripBased,
    );
    branchStock = {
      branchId,
      sellingPriceMinor: packSellingPriceMinor,
      packSellingPriceMinor,
      stripSellingPriceMinor,
      packageSellingPriceMinor: isStripBased
        ? isStripBarcode
          ? stripSellingPriceMinor
          : packSellingPriceMinor
        : packSellingPriceMinor * conversionFactor,
      availableQuantity: fefo.availableQuantity,
      availableCompletePacks: breakdown.completePacks,
      availableLooseStrips: breakdown.looseStrips,
      expiredStockQuantity: fefo.expiredStockQuantity,
      nearestExpiryDate: fefo.eligibleBatches[0]?.expiryDate ?? null,
      stockStatus:
        stockRow?.stockStatus ??
        (fefo.availableQuantity > 0 ? "in_stock" : "out_of_stock"),
    };
    fefoBatches = fefo;
  }

  return {
    exists: true,
    parsed: publicParsed,
    medicine: enriched,
    barcodeRecord,
    defaultSaleUnit,
    packageUnit,
    conversionFactor,
    branchStock,
    fefoBatches,
    externalSuggestions: [],
  };
};

/** Backward-compatible wrapper for POST /medicines/scan-barcode */
export const scanMedicineBarcode = async (rawBarcode, user, options = {}) =>
  identifyMedicineByBarcode(rawBarcode, user, options);

export const getMedicine = async (id, user) => {
  const med = await MedicineModel.findOne({
    _id: id,
    ...catalogFilterForUser(user),
  }).lean();
  if (!med) throw NotFoundException({ message: "Medicine not found" });
  const [enriched] = await enrichMedicines([med], user);
  return enriched;
};

export const createMedicine = async (input, user, ip) => {
  const isGlobal = user.role === RoleEnum.SUPER_ADMIN;
  const ownerId = isGlobal ? null : user.ownerId;
  if (!isGlobal && !ownerId) {
    throw ForbiddenException({ message: "Tenant context is required to create medicines" });
  }
  const scope = isGlobal ? MedicineScopeEnum.GLOBAL : MedicineScopeEnum.TENANT;
  const scopeFilter = barcodeScopeFilterForUser(user);

  let normalizedBarcode = input.barcode;
  if (input.barcode) {
    const parsed = normalizeBarcodeOrThrow(input.barcode);
    normalizedBarcode = parsed.barcode;
    const [dup, altDup] = await Promise.all([
      MedicineModel.exists({
        barcode: { $in: parsed.lookupCandidates },
        ...scopeFilter,
      }),
      MedicineBarcodeModel.exists({
        barcode: { $in: parsed.lookupCandidates },
        ...ACTIVE_BARCODE_FILTER,
        ...scopeFilter,
      }),
    ]);
    if (dup || altDup) {
      throw ConflictException({
        message: "A medicine with this barcode already exists",
      });
    }
  }

  let parsedAlts = [];
  if (input.alternativeBarcodes?.length) {
    const rawParsed = input.alternativeBarcodes.map((b) =>
      normalizeBarcodeOrThrow(b),
    );
    const seen = new Set(normalizedBarcode ? [normalizedBarcode] : []);
    for (const p of rawParsed) {
      if (!seen.has(p.barcode)) {
        seen.add(p.barcode);
        parsedAlts.push(p);
      }
    }
    if (parsedAlts.length) {
      const allAltCandidates = [
        ...new Set(parsedAlts.flatMap((p) => p.lookupCandidates)),
      ].filter((c) => c !== normalizedBarcode);
      const [dupPrimary, dupAlt] = await Promise.all([
        MedicineModel.exists({
          barcode: { $in: allAltCandidates },
          ...scopeFilter,
        }),
        MedicineBarcodeModel.exists({
          barcode: { $in: allAltCandidates },
          ...ACTIVE_BARCODE_FILTER,
          ...scopeFilter,
        }),
      ]);
      if (dupPrimary || dupAlt) {
        throw ConflictException({
          message: "An alternative barcode is already assigned to another medicine",
        });
      }
    }
  }

  const normalizedDosageForm =
    input.dosageForm !== undefined
      ? normalizeDosageForm(input.dosageForm, { rejectTube: true })
      : undefined;

  const defaultPkg = classifyMedicinePackaging({
    nameEn: input.brandName,
    nameAr: input.brandNameAr,
    dosageForm: normalizedDosageForm,
    units: 1,
  });
  const normalizedPkg = normalizePackagingInput(input, defaultPkg);

  let created;
  try {
    created = await runInTransaction(async (session) => {
      const [med] = await MedicineModel.create(
        [
          {
            scope,
            ownerId,
            brandName: input.brandName,
            brandNameAr: input.brandNameAr,
            genericName: input.genericName,
            alternativeNames: input.alternativeNames ?? [],
            barcode: normalizedBarcode,
            manufacturer: input.manufacturer,
            activeIngredient: input.activeIngredient,
            concentration: input.concentration,
            dosageForm: normalizedDosageForm,
            packageSize: input.packageSize,
            unitOfMeasurement: input.unitOfMeasurement ?? "box",
            isStripBased: normalizedPkg.isStripBased,
            stripsPerPack: normalizedPkg.stripsPerPack,
            unitsPerStrip: normalizedPkg.unitsPerStrip,
            packagingType: normalizedPkg.packagingType,
            imageUrl: input.imageUrl,
            registrationNumber: input.registrationNumber,
            registrationStatus:
              input.registrationStatus ?? MedicineRegistrationStatusEnum.UNKNOWN,
            dataSource: input.dataSource ?? MedicineDataSourceEnum.MANUAL,
            verificationStatus: MedicineVerificationStatusEnum.VERIFIED,
            verifiedBy: user._id,
            verifiedAt: new Date(),
            defaultPurchasePriceMinor: input.defaultPurchasePriceMinor ?? 0,
            defaultSellingPriceMinor: input.defaultSellingPriceMinor ?? 0,
            defaultStripSellingPriceMinor:
              input.defaultStripSellingPriceMinor ?? null,
            createdBy: user._id,
          },
        ],
        { session },
      );

      if (parsedAlts.length) {
        await MedicineBarcodeModel.create(
          parsedAlts.map((p) => ({
            medicineId: med._id,
            ownerId,
            barcode: p.barcode,
            format: p.format,
            barcodeType: BarcodeTypeEnum.PACKAGE,
            packageUnit: input.unitOfMeasurement ?? "box",
            conversionFactor: normalizedPkg.isStripBased
              ? normalizedPkg.stripsPerPack
              : 1,
            source: BarcodeSourceEnum.MANUAL,
            isVerified: true,
            isActive: true,
            createdBy: user._id,
          })),
          { session, ordered: true },
        );
      }

      if (
        !isGlobal &&
        (input.minStockThreshold !== undefined ||
          input.defaultStripSellingPriceMinor !== undefined)
      ) {
        await TenantMedicineSettingModel.create(
          [
            {
              ownerId,
              medicineId: med._id,
              sellingPriceMinor: input.defaultSellingPriceMinor,
              stripSellingPriceMinor: input.defaultStripSellingPriceMinor ?? null,
              defaultPurchasePriceMinor: input.defaultPurchasePriceMinor,
              ...(input.minStockThreshold !== undefined
                ? { minStockThreshold: input.minStockThreshold }
                : {}),
              updatedBy: user._id,
            },
          ],
          { session },
        );
      }

      await logActivity({
        userId: user._id,
        ownerId,
        action: ActivityActionEnum.MEDICINE_CREATED,
        entityType: "medicine",
        entityId: med._id,
        newValues: { brandName: med.brandName, barcode: med.barcode, scope },
        ip,
        session,
      });

      return med;
    });
  } catch (e) {
    if (e?.code === 11000) {
      throw ConflictException({
        message: "A medicine with this barcode already exists",
      });
    }
    throw e;
  }

  const savedMed = await getMedicine(created._id, user);
  const medBarcodes = [
    normalizedBarcode,
    ...parsedAlts.map((p) => p.barcode),
  ].filter(Boolean);
  if (medBarcodes.length > 0) {
    await syncBarcodesForInvoiceSafe({
      source: CATALOG_SYNC_SOURCES.MANUAL,
      entries: medBarcodes.map((b) => ({ barcode: b, medicine: savedMed })),
    });
  }

  return savedMed;
};

export const updateMedicine = async (id, patch, user, ip) => {
  const med = await MedicineModel.findOne({
    _id: id,
    ...catalogFilterForUser(user),
  });
  if (!med) throw NotFoundException({ message: "Medicine not found" });

  // Owner editing a GLOBAL medicine only writes to their tenant commercial overlay!
  if (med.scope === MedicineScopeEnum.GLOBAL && user.role !== RoleEnum.SUPER_ADMIN) {
    const overlay = {};
    if (patch.defaultSellingPriceMinor !== undefined)
      overlay.sellingPriceMinor = patch.defaultSellingPriceMinor;
    if (patch.defaultStripSellingPriceMinor !== undefined)
      overlay.stripSellingPriceMinor = patch.defaultStripSellingPriceMinor;
    if (patch.defaultPurchasePriceMinor !== undefined)
      overlay.defaultPurchasePriceMinor = patch.defaultPurchasePriceMinor;
    if (patch.minStockThreshold !== undefined)
      overlay.minStockThreshold = patch.minStockThreshold;

    await TenantMedicineSettingModel.findOneAndUpdate(
      { ownerId: user.ownerId, medicineId: med._id },
      { $set: { ...overlay, updatedBy: user._id } },
      { upsert: true, new: true },
    );
    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      action: ActivityActionEnum.MEDICINE_UPDATED,
      entityType: "medicine",
      entityId: med._id,
      newValues: overlay,
      ip,
    });
    return getMedicine(id, user);
  }

  const { minStockThreshold, ...medFields } = patch;
  const packagingRequested =
    medFields.isStripBased !== undefined ||
    medFields.stripsPerPack !== undefined ||
    medFields.unitsPerStrip !== undefined ||
    medFields.packagingType !== undefined;
  if (packagingRequested) {
    const nextPkg = normalizePackagingInput(medFields, {
      isStripBased: Boolean(med.isStripBased),
      stripsPerPack: med.stripsPerPack ?? 1,
      unitsPerStrip: med.unitsPerStrip ?? null,
      packagingType: med.packagingType ?? "whole_pack",
    });
    const structureChanged =
      nextPkg.isStripBased !== Boolean(med.isStripBased) ||
      nextPkg.stripsPerPack !== (med.stripsPerPack ?? 1);
    if (structureChanged) {
      const [hasBatch, hasStock] = await Promise.all([
        StockBatchModel.exists({
          medicineId: med._id,
          remainingQuantity: { $gt: 0 },
          ...(user.ownerId ? { ownerId: user.ownerId } : {}),
        }),
        PharmacyStockModel.exists({
          medicineId: med._id,
          availableQuantity: { $gt: 0 },
          ...(user.ownerId ? { ownerId: user.ownerId } : {}),
        }),
      ]);
      if (hasBatch || hasStock) {
        throw ConflictException({
          message:
            "Cannot change strip packaging configuration while active stock or batches exist for this medicine. Adjust stock to zero first.",
        });
      }
    }
    medFields.isStripBased = nextPkg.isStripBased;
    medFields.stripsPerPack = nextPkg.stripsPerPack;
    medFields.unitsPerStrip = nextPkg.unitsPerStrip;
    medFields.packagingType = nextPkg.packagingType;
  }
  if (medFields.barcode) {
    const parsed = normalizeBarcodeOrThrow(medFields.barcode);
    const scopeFilter = barcodeScopeFilterForUser(user);
    const [dupPrimary, dupAlt] = await Promise.all([
      MedicineModel.exists({
        _id: { $ne: med._id },
        barcode: { $in: parsed.lookupCandidates },
        ...scopeFilter,
      }),
      MedicineBarcodeModel.exists({
        medicineId: { $ne: med._id },
        barcode: { $in: parsed.lookupCandidates },
        ...ACTIVE_BARCODE_FILTER,
        ...scopeFilter,
      }),
    ]);
    if (dupPrimary || dupAlt) {
      throw ConflictException({
        message: "A medicine with this barcode already exists",
      });
    }
    medFields.barcode = parsed.barcode;
  }
  if (medFields.dosageForm !== undefined) {
    medFields.dosageForm = normalizeDosageForm(medFields.dosageForm, {
      rejectTube: true,
    });
    medFields.dosageFormReviewRequired = false;
  }
  Object.assign(med, medFields);
  try {
    await med.save();
  } catch (e) {
    if (e.code === 11000) {
      throw ConflictException({
        message: "A medicine with this barcode already exists",
      });
    }
    throw e;
  }

  if (user.ownerId && minStockThreshold !== undefined) {
    await TenantMedicineSettingModel.findOneAndUpdate(
      { ownerId: user.ownerId, medicineId: med._id },
      { $set: { minStockThreshold, updatedBy: user._id } },
      { upsert: true },
    );
  }

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId ?? null,
    action: ActivityActionEnum.MEDICINE_UPDATED,
    entityType: "medicine",
    entityId: med._id,
    newValues: patch,
    ip,
  });
  const updatedMed = await getMedicine(id, user);
  if (medFields.barcode) {
    await syncBarcodesForInvoiceSafe({
      source: CATALOG_SYNC_SOURCES.MANUAL,
      entries: [{ barcode: medFields.barcode, medicine: updatedMed }],
    });
  }
  return updatedMed;
};

export const archiveMedicine = async (id, status, user, ip) => {
  const med = await MedicineModel.findOne({
    _id: id,
    ...catalogFilterForUser(user),
  });
  if (!med) throw NotFoundException({ message: "Medicine not found" });
  if (med.scope === MedicineScopeEnum.GLOBAL && user.role !== RoleEnum.SUPER_ADMIN) {
    throw ForbiddenException({
      message: "Only Super Admin can archive global catalog medicines",
    });
  }
  const oldStatus = med.status;
  med.status = status;
  await med.save();
  await logActivity({
    userId: user._id,
    ownerId: user.ownerId ?? null,
    action: ActivityActionEnum.MEDICINE_ARCHIVED,
    entityType: "medicine",
    entityId: med._id,
    oldValues: { status: oldStatus },
    newValues: { status },
    ip,
  });
  return getMedicine(id, user);
};

/**
 * Registers a barcode (with optional package unit, conversion factor, type & source)
 * on an existing medicine. Accepts either a raw barcode string (legacy) or a metadata payload.
 */
export const addAlternativeBarcode = async (id, input, user, ip) => {
  const payload = typeof input === "string" ? { barcode: input } : input;
  const med = await MedicineModel.findOne({
    _id: id,
    ...catalogFilterForUser(user),
  }).lean();
  if (!med) throw NotFoundException({ message: "Medicine not found" });

  const parsed = normalizeBarcodeOrThrow(payload.barcode);
  const scopeFilter = barcodeScopeFilterForUser(user);
  const [dupPrimary, dupAlt] = await Promise.all([
    MedicineModel.exists({
      barcode: { $in: parsed.lookupCandidates },
      ...scopeFilter,
    }),
    MedicineBarcodeModel.exists({
      barcode: { $in: parsed.lookupCandidates },
      ...ACTIVE_BARCODE_FILTER,
      ...scopeFilter,
    }),
  ]);
  if (dupPrimary || dupAlt) {
    throw ConflictException({ message: "Barcode is already assigned" });
  }

  const ownerId = user.role === RoleEnum.SUPER_ADMIN ? null : user.ownerId;
  const docData = {
    medicineId: med._id,
    ownerId,
    barcode: parsed.barcode,
    format: payload.format ?? parsed.format,
    barcodeType: payload.barcodeType ?? BarcodeTypeEnum.PACKAGE,
    packageUnit: payload.packageUnit ?? med.unitOfMeasurement ?? "box",
    conversionFactor: payload.conversionFactor ?? 1,
    source: payload.source ?? BarcodeSourceEnum.MANUAL,
    isVerified: payload.isVerified ?? true,
    isActive: true,
    createdBy: user._id,
  };

  try {
    await MedicineBarcodeModel.create(docData);
  } catch (e) {
    if (e.code === 11000) {
      throw ConflictException({ message: "Barcode is already assigned" });
    }
    throw e;
  }

  await logActivity({
    userId: user._id,
    ownerId,
    action: ActivityActionEnum.BARCODE_REGISTERED,
    entityType: "medicine",
    entityId: med._id,
    newValues: {
      addedBarcode: parsed.barcode,
      packageUnit: docData.packageUnit,
      conversionFactor: docData.conversionFactor,
      barcodeType: docData.barcodeType,
    },
    ip,
  });
  const updatedMed = await getMedicine(id, user);
  await syncBarcodesForInvoiceSafe({
    source: CATALOG_SYNC_SOURCES.MANUAL,
    entries: [{ barcode: parsed.barcode, medicine: updatedMed }],
  });
  return updatedMed;
};

export const updateMedicineBarcode = async (
  medicineId,
  barcodeId,
  patch,
  user,
  ip,
) => {
  const med = await MedicineModel.findOne({
    _id: medicineId,
    ...catalogFilterForUser(user),
  }).lean();
  if (!med) throw NotFoundException({ message: "Medicine not found" });

  const expectedOwnerId =
    user.role === RoleEnum.SUPER_ADMIN ? null : user.ownerId;
  const record = await MedicineBarcodeModel.findOne({
    _id: barcodeId,
    medicineId: med._id,
  });
  if (!record) throw NotFoundException({ message: "Barcode record not found" });

  // Tenant owners may only edit their own tenant-assigned barcodes (not global ones)
  if (
    user.role !== RoleEnum.SUPER_ADMIN &&
    String(record.ownerId ?? "") !== String(expectedOwnerId ?? "")
  ) {
    throw ForbiddenException({
      message: "You can only modify your own tenant barcode assignments",
    });
  }

  // If re-activating a deactivated barcode, ensure no active collision exists
  if (patch.isActive === true && record.isActive === false) {
    const scopeFilter = barcodeScopeFilterForUser(user);
    const [dupPrimary, dupAlt] = await Promise.all([
      MedicineModel.exists({ barcode: record.barcode, ...scopeFilter }),
      MedicineBarcodeModel.exists({
        _id: { $ne: record._id },
        barcode: record.barcode,
        ...ACTIVE_BARCODE_FILTER,
        ...scopeFilter,
      }),
    ]);
    if (dupPrimary || dupAlt) {
      throw ConflictException({ message: "Barcode is already assigned" });
    }
  }

  const oldValues = {
    barcodeType: record.barcodeType,
    packageUnit: record.packageUnit,
    conversionFactor: record.conversionFactor,
    isVerified: record.isVerified,
    isActive: record.isActive,
  };

  Object.assign(record, patch, { updatedBy: user._id });
  await record.save();

  await logActivity({
    userId: user._id,
    ownerId: expectedOwnerId,
    action: ActivityActionEnum.BARCODE_UPDATED,
    entityType: "medicine",
    entityId: med._id,
    oldValues,
    newValues: { barcodeId: record._id, barcode: record.barcode, ...patch },
    ip,
  });
  return getMedicine(medicineId, user);
};

export const deactivateMedicineBarcode = async (
  medicineId,
  barcodeId,
  user,
  ip,
) => {
  const med = await MedicineModel.findOne({
    _id: medicineId,
    ...catalogFilterForUser(user),
  }).lean();
  if (!med) throw NotFoundException({ message: "Medicine not found" });

  const expectedOwnerId =
    user.role === RoleEnum.SUPER_ADMIN ? null : user.ownerId;
  const record = await MedicineBarcodeModel.findOne({
    _id: barcodeId,
    medicineId: med._id,
  });
  if (!record) throw NotFoundException({ message: "Barcode record not found" });

  if (
    user.role !== RoleEnum.SUPER_ADMIN &&
    String(record.ownerId ?? "") !== String(expectedOwnerId ?? "")
  ) {
    throw ForbiddenException({
      message: "You can only remove your own tenant barcode assignments",
    });
  }

  record.isActive = false;
  record.updatedBy = user._id;
  await record.save();

  await logActivity({
    userId: user._id,
    ownerId: expectedOwnerId,
    action: ActivityActionEnum.BARCODE_DEACTIVATED,
    entityType: "medicine",
    entityId: med._id,
    oldValues: { barcode: record.barcode, isActive: true },
    newValues: { barcode: record.barcode, isActive: false },
    ip,
  });
  return getMedicine(medicineId, user);
};

/**
 * Mark or update a medicine's catalog verification & Egyptian registration status.
 */
export const verifyMedicine = async (id, patch, user, ip) => {
  const med = await MedicineModel.findOne({
    _id: id,
    ...catalogFilterForUser(user),
  });
  if (!med) throw NotFoundException({ message: "Medicine not found" });
  if (med.scope === MedicineScopeEnum.GLOBAL && user.role !== RoleEnum.SUPER_ADMIN) {
    throw ForbiddenException({
      message: "Only Super Admin can verify global catalog medicines",
    });
  }

  const oldValues = {
    verificationStatus: med.verificationStatus,
    registrationNumber: med.registrationNumber,
    registrationStatus: med.registrationStatus,
    dataSource: med.dataSource,
  };

  med.verificationStatus =
    patch.verificationStatus ?? MedicineVerificationStatusEnum.VERIFIED;
  if (patch.registrationNumber !== undefined) {
    med.registrationNumber = patch.registrationNumber;
  }
  if (patch.registrationStatus !== undefined) {
    med.registrationStatus = patch.registrationStatus;
  }
  if (patch.dataSource !== undefined) {
    med.dataSource = patch.dataSource;
  }
  if (med.verificationStatus === MedicineVerificationStatusEnum.VERIFIED) {
    med.verifiedBy = user._id;
    med.verifiedAt = new Date();
  }
  await med.save();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId ?? null,
    action: ActivityActionEnum.MEDICINE_VERIFIED,
    entityType: "medicine",
    entityId: med._id,
    oldValues,
    newValues: {
      verificationStatus: med.verificationStatus,
      registrationNumber: med.registrationNumber,
      registrationStatus: med.registrationStatus,
      dataSource: med.dataSource,
    },
    ip,
  });
  return getMedicine(id, user);
};

/**
 * Bulk-import medicines into the caller's catalog (global for Super Admin, tenant for Owner)
 * from CSV, Excel (.xlsx), or JSON.
 * - Supports `dryRun: true` for validation preview without DB writes.
 * - NEVER overwrites verified local or official EDA records with unverified imported data.
 */
export const importMedicineCatalog = async (
  { file, records, dataSource = MedicineDataSourceEnum.IMPORTED_UNVERIFIED, dryRun = false },
  user,
  ip,
) => {
  const rawRows = file
    ? await parseCatalogImportBuffer({
        buffer: file.buffer,
        fileName: file.originalname || file.originalName || "",
        mimeType: file.mimetype || file.mimeType || "",
      })
    : Array.isArray(records)
      ? records
      : [];

  if (!rawRows.length) {
    throw BadRequestException({
      message: "No medicine rows found in the uploaded file or payload",
    });
  }
  if (rawRows.length > 2000) {
    throw BadRequestException({
      message: "Catalog import is limited to 2,000 rows per batch",
    });
  }

  const isGlobal = user.role === RoleEnum.SUPER_ADMIN;
  const ownerId = isGlobal ? null : user.ownerId;
  const scope = isGlobal ? MedicineScopeEnum.GLOBAL : MedicineScopeEnum.TENANT;
  const scopeFilter = barcodeScopeFilterForUser(user);

  const validRows = [];
  const errors = [];
  const seenBarcodes = new Set();

  rawRows.forEach((raw, idx) => {
    const res = normalizeImportRow(raw, idx + 1, { dataSource });
    if (!res.valid) {
      errors.push({ row: res.rowIndex, error: res.error });
      return;
    }
    if (res.record.barcode) {
      if (seenBarcodes.has(res.record.barcode)) {
        errors.push({
          row: res.rowIndex,
          error: `Duplicate barcode "${res.record.barcode}" within import batch`,
        });
        return;
      }
      seenBarcodes.add(res.record.barcode);
    }
    validRows.push(res);
  });

  const now = new Date();
  let createdCount = 0;
  let updatedCount = 0;
  let skippedVerifiedCount = 0;
  let skippedConflictCount = 0;
  const preview = [];

  for (const item of validRows) {
    const rec = item.record;
    let existing = null;

    if (rec.barcode) {
      // Check barcode conflict across primary & active alt barcodes
      const altMatch = await MedicineBarcodeModel.findOne({
        barcode: rec.barcode,
        ...ACTIVE_BARCODE_FILTER,
        ...scopeFilter,
      }).lean();
      if (altMatch) {
        existing = await MedicineModel.findOne({
          _id: altMatch.medicineId,
          ...catalogFilterForUser(user),
        });
      }
      if (!existing) {
        existing = await MedicineModel.findOne({
          barcode: rec.barcode,
          ...catalogFilterForUser(user),
        });
      }
    }

    if (!existing && rec.registrationNumber) {
      existing = await MedicineModel.findOne({
        registrationNumber: rec.registrationNumber,
        scope,
        ownerId,
      });
    }

    if (existing) {
      // Tenant cannot overwrite global records
      if (existing.scope === MedicineScopeEnum.GLOBAL && !isGlobal) {
        skippedConflictCount += 1;
        preview.push({
          row: item.rowIndex,
          brandName: rec.brandName,
          barcode: rec.barcode ?? null,
          action: "skipped_global_exists",
        });
        continue;
      }
      if (!canOverwriteExistingMedicine(existing, dataSource)) {
        skippedVerifiedCount += 1;
        preview.push({
          row: item.rowIndex,
          brandName: rec.brandName,
          barcode: rec.barcode ?? null,
          action: "skipped_verified_protected",
        });
        continue;
      }
      updatedCount += 1;
      preview.push({
        row: item.rowIndex,
        brandName: rec.brandName,
        barcode: rec.barcode ?? null,
        action: "update",
      });
      if (!dryRun) {
        Object.assign(existing, {
          ...rec,
          importedAt: now,
          ...(rec.verificationStatus === MedicineVerificationStatusEnum.VERIFIED
            ? { verifiedBy: user._id, verifiedAt: now }
            : {}),
        });
        await existing.save();
      }
    } else {
      createdCount += 1;
      preview.push({
        row: item.rowIndex,
        brandName: rec.brandName,
        barcode: rec.barcode ?? null,
        action: "create",
      });
      if (!dryRun) {
        await MedicineModel.create({
          scope,
          ownerId,
          ...rec,
          importedAt: now,
          ...(rec.verificationStatus === MedicineVerificationStatusEnum.VERIFIED
            ? { verifiedBy: user._id, verifiedAt: now }
            : {}),
          createdBy: user._id,
        });
      }
    }
  }

  if (!dryRun && (createdCount > 0 || updatedCount > 0)) {
    await logActivity({
      userId: user._id,
      ownerId,
      action: ActivityActionEnum.MEDICINE_CATALOG_IMPORTED,
      entityType: "medicine",
      newValues: {
        dataSource,
        totalRows: rawRows.length,
        createdCount,
        updatedCount,
        skippedVerifiedCount,
        skippedConflictCount,
        errorCount: errors.length,
      },
      ip,
    });
  }

  return {
    dryRun: Boolean(dryRun),
    dataSource,
    totalRows: rawRows.length,
    createdCount,
    updatedCount,
    skippedVerifiedCount,
    skippedConflictCount,
    errorCount: errors.length,
    errors: errors.slice(0, 100),
    preview: preview.slice(0, 50),
  };
};
