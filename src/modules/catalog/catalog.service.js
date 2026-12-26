import {
  ActivityActionEnum,
  BarcodeSourceEnum,
  BarcodeTypeEnum,
  MedicineDataSourceEnum,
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
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { runInTransaction } from "../../common/services/db.transaction.js";
import {
  buildMeta,
  buildMultiFieldTextClause,
  escapeRegex,
  parsePagination,
} from "../../common/utils/index.js";
import {
  MedicineBarcodeModel,
  MedicineCatalogModel,
  MedicineModel,
  PharmacyStockModel,
  StockBatchModel,
  TenantMedicineSettingModel,
} from "../../DB/models/index.js";
import { parseScannedBarcode } from "../medicine/barcode.parser.js";
import { buildBarcodeMatchClause } from "../medicine/barcodeSearch.service.js";
import { normalizeDosageForm } from "../medicine/dosageForm.util.js";
import { getMedicine, identifyMedicineByBarcode } from "../medicine/medicine.service.js";
import {
  classifyMedicinePackaging,
  normalizePackagingInput,
} from "../medicine/packaging.util.js";
import {
  normalizeCatalogReadRecord,
  normalizeReferenceText,
  parseEgDrugsRecords,
} from "./catalog.parser.js";
import { validateScannerItemPricing } from "../accounting/costing.calc.js";
import {
  CATALOG_SYNC_SOURCES,
  syncBarcodesForInvoiceSafe,
} from "./barcodeSync.service.js";
export {
  CATALOG_SYNC_SOURCES,
  syncBarcodeToReferenceCatalog,
  syncBarcodesForInvoiceSafe,
} from "./barcodeSync.service.js";

const CHUNK_SIZE = 1000;

/**
 * Safe, repeatable bulk upsert into `medicine_catalog`.
 * NEVER creates tenant medicines or touches pharmacy inventory/batches.
 */
export const importReferenceCatalogDataset = async (
  { records, source = "eg_drugs_json", dryRun = false },
  user = null,
  ip = null,
) => {
  const { docs, report } = parseEgDrugsRecords(records, { source });

  let upsertedCount = 0;
  let modifiedCount = 0;
  let matchedCount = 0;

  if (!dryRun && docs.length > 0) {
    const importedAt = new Date();
    for (let i = 0; i < docs.length; i += CHUNK_SIZE) {
      const slice = docs.slice(i, i + CHUNK_SIZE);
      const ops = slice.map((doc) => ({
        updateOne: {
          filter: { source: doc.source, sourceId: doc.sourceId },
          update: {
            $set: {
              ...doc,
              normalizedBarcode: doc.barcode || null,
              verificationStatus: "verified",
              dataCompleteness: "complete",
              importedAt,
            },
          },
          upsert: true,
        },
      }));
      const res = await MedicineCatalogModel.bulkWrite(ops, { ordered: false });
      upsertedCount += res.upsertedCount ?? 0;
      modifiedCount += res.modifiedCount ?? 0;
      matchedCount += res.matchedCount ?? 0;
    }

    if (user) {
      await logActivity({
        userId: user._id,
        ownerId: user.ownerId ?? null,
        action: ActivityActionEnum.MEDICINE_CATALOG_IMPORTED,
        entityType: "medicine_catalog",
        newValues: {
          source,
          totalRecords: report.totalRecords,
          upsertedCount,
          modifiedCount,
        },
        ip,
      });
    }
  }

  return {
    dryRun,
    ...report,
    upsertedCount,
    modifiedCount,
    matchedCount,
    importedCount: dryRun ? 0 : upsertedCount + matchedCount,
  };
};

export const searchReferenceCatalog = async (query) => {
  const p = parsePagination(query, {
    sortable: ["nameEn", "referencePriceMinor", "sourceId", "updatedAt"],
    defaultSort: "nameEn:asc",
    maxLimit: 100,
  });

  const filter = {};
  if (query.hasBarcode === "true") {
    filter.barcode = { $ne: null };
  } else if (query.hasBarcode === "false") {
    filter.barcode = null;
  }
  if (query.duplicateOnly === "true" || query.hasDuplicateBarcode === "true") {
    filter.hasDuplicateBarcode = true;
  }

  if (query.barcode) {
    const bcPrimary = buildBarcodeMatchClause("barcode", query.barcode);
    const bcArray = buildBarcodeMatchClause("barcodes", query.barcode);
    filter.$or = [
      ...(bcPrimary ? [bcPrimary] : []),
      ...(bcArray ? [bcArray] : []),
    ];
  } else if (query.search) {
    const s = query.search.trim();
    const norm = normalizeReferenceText(s);
    const normRx = new RegExp(escapeRegex(norm), "i");
    const bcPrimary = buildBarcodeMatchClause("barcode", s);
    const bcArray = buildBarcodeMatchClause("barcodes", s);
    const textClause = buildMultiFieldTextClause(s, [
      "nameEn",
      "nameAr",
      "normalizedName",
      "activeIngredient",
      "strength",
      "dosageForm",
      "manufacturer",
      "category",
      // Legacy raw eg_drugs.json fields (in case production DB contains unnormalized imports)
      "name",
      "arabic",
      "active",
      "company",
      "description",
    ]);
    filter.$or = [
      ...(bcPrimary ? [bcPrimary] : []),
      ...(bcArray ? [bcArray] : []),
      { normalizedName: normRx },
      ...(textClause ? [textClause] : []),
    ];
  }

  const [rows, total] = await Promise.all([
    MedicineCatalogModel.find(filter).setOptions({ strictQuery: false })
      .select("-rawRecord")
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .lean(),
    MedicineCatalogModel.countDocuments(filter).setOptions({ strictQuery: false }),
  ]);

  const normalizedRows = rows.map(normalizeCatalogReadRecord);

  return {
    count: normalizedRows.length,
    data: normalizedRows,
    meta: buildMeta({ ...p, total }),
  };
};

/**
 * Unified Barcode Lookup Priority (Phase 1 & 2):
 * 1. Parses barcode (1D EAN/UPC/Code128/ITF or 2D GS1 DataMatrix).
 * 2. Searches centralized `medicine_catalog` (returns ALL matching candidates if duplicate barcode).
 * 3. Also checks tenant/global `MedicineModel` + `MedicineBarcodeModel` so linked tenant records are reused.
 * NEVER mutates inventory or auto-selects ambiguous duplicate barcodes.
 */
export const lookupUnifiedBarcode = async (rawCode, user, { branchId } = {}) => {
  const parsed = parseScannedBarcode(rawCode);
  const candidates = parsed.lookupCandidates.length
    ? parsed.lookupCandidates
    : [String(rawCode ?? "").trim()].filter(Boolean);

  const [catalogMatches, tenantIdentified] = await Promise.all([
    candidates.length
      ? MedicineCatalogModel.find({
          $or: [
            { barcode: { $in: candidates } },
            { barcodes: { $in: candidates } },
          ],
        })
          .select("-rawRecord")
          .limit(20)
          .lean()
      : [],
    identifyMedicineByBarcode(rawCode, user, {
      branchId,
      includeExternal: false,
    }),
  ]);

  const enrichedCatalogMatches = catalogMatches.map((raw) => {
    const m = normalizeCatalogReadRecord(raw);
    if (m.packagingType && m.stripsPerPack !== undefined && m.isStripBased !== undefined) {
      return m;
    }
    const pkg = classifyMedicinePackaging({
      nameEn: m.nameEn,
      nameAr: m.nameAr,
      dosageForm: m.dosageForm,
      units: m.unitsPerPackage ?? 1,
    });
    return { ...m, ...pkg };
  });

  const foundInTenant = Boolean(tenantIdentified.exists && tenantIdentified.medicine);
  const foundInCatalog = enrichedCatalogMatches.length > 0;
  const isAmbiguous = enrichedCatalogMatches.length > 1 && !foundInTenant;
  const status = foundInTenant
    ? "tenant_matched"
    : enrichedCatalogMatches.length > 1
      ? "ambiguous_catalog"
      : enrichedCatalogMatches.length === 1
        ? "catalog_matched"
        : "not_found";

  // Automatically register valid complete scanned barcodes that do not yet exist in `medicine_catalog`
  // (non-blocking; keeps `status: "not_found"` on initial scan so review modal lets user enter details)
  const resolvedCode = tenantIdentified.parsed?.barcode ?? parsed.barcode ?? null;
  if (!foundInCatalog && resolvedCode && !parsed.errors?.length) {
    await syncBarcodesForInvoiceSafe({
      source: CATALOG_SYNC_SOURCES.INVOICE_PURCHASE,
      entries: [
        {
          barcode: resolvedCode,
          medicine: tenantIdentified.medicine ?? null,
        },
      ],
    });
  }

  return {
    status,
    barcode: tenantIdentified.parsed?.barcode ?? parsed.barcode ?? null,
    ambiguous: isAmbiguous,
    warnings: tenantIdentified.parsed?.warnings ?? parsed.warnings ?? [],
    parsed: tenantIdentified.parsed,
    foundInCatalog,
    foundInTenant,
    isAmbiguous,
    catalogMatches: enrichedCatalogMatches,
    tenantMedicine: tenantIdentified.medicine ?? null,
    barcodeRecord: tenantIdentified.barcodeRecord ?? null,
    packageUnit: tenantIdentified.packageUnit ?? null,
    conversionFactor: tenantIdentified.conversionFactor ?? 1,
    branchStock: tenantIdentified.branchStock ?? null,
  };
};

/**
 * Matches a free-text / OCR medicine item against `medicine_catalog`
 * (barcode first, then normalized name + strength + dosage form + manufacturer).
 */
export const matchReferenceCatalogForOcr = async ({
  barcode,
  extractedName,
  activeIngredient,
  strength,
  dosageForm,
  manufacturer,
}) => {
  if (barcode) {
    const parsed = parseScannedBarcode(barcode);
    const candidates = parsed.lookupCandidates;
    if (candidates.length) {
      const hits = await MedicineCatalogModel.find({
        $or: [
          { barcode: { $in: candidates } },
          { barcodes: { $in: candidates } },
        ],
      })
        .select("-rawRecord")
        .limit(10)
        .lean();
      if (hits.length) {
        const normalizedHits = hits.map(normalizeCatalogReadRecord);
        return {
          reliableMatch: normalizedHits.length === 1 ? normalizedHits[0] : null,
          isAmbiguous: normalizedHits.length > 1,
          matches: normalizedHits.map((h) => ({ ...h, score: 1.0, matchReason: "barcode" })),
        };
      }
    }
  }

  const rawName = String(extractedName ?? "").trim();
  const norm = normalizeReferenceText(rawName);
  const firstToken = norm.split(/\s+/).find((t) => t.length >= 2);
  const activeToken = normalizeReferenceText(activeIngredient)
    .split(/\s+/)
    .find((t) => t.length >= 3);

  if (!firstToken && !activeToken) {
    return { reliableMatch: null, isAmbiguous: false, matches: [] };
  }

  const orClauses = [];
  if (firstToken) {
    const rx = new RegExp(escapeRegex(firstToken), "i");
    orClauses.push(
      { normalizedName: rx },
      { nameAr: rx },
      { nameEn: rx },
      { name: rx },
      { arabic: rx },
    );
  }
  if (activeToken) {
    const rx = new RegExp(escapeRegex(activeToken), "i");
    orClauses.push({ activeIngredient: rx }, { active: rx });
  }

  const rawRows = await MedicineCatalogModel.find({ $or: orClauses }).setOptions({ strictQuery: false })
    .select("-rawRecord")
    .limit(20)
    .lean();
  const rows = rawRows.map(normalizeCatalogReadRecord);

  if (!rows.length) {
    return { reliableMatch: null, isAmbiguous: false, matches: [] };
  }

  const lowerStrength = String(strength ?? "").trim().toLowerCase();
  const lowerForm = String(dosageForm ?? "").trim().toLowerCase();
  const lowerCompany = String(manufacturer ?? "").trim().toLowerCase();
  const lowerActive = String(activeIngredient ?? "").trim().toLowerCase();

  const scored = rows
    .map((m) => {
      let score = 0.35;
      const nEn = m.normalizedName || "";
      const nAr = normalizeReferenceText(m.nameAr);
      if (norm && (nEn === norm || (nAr && nAr === norm))) {
        score = 0.95;
      } else if (
        norm &&
        ((nEn && (nEn.includes(norm) || norm.includes(nEn))) ||
          (nAr && (nAr.includes(norm) || norm.includes(nAr))))
      ) {
        score = 0.78;
      }
      if (lowerStrength && m.strength && m.strength.toLowerCase().includes(lowerStrength)) {
        score = Math.min(0.99, score + 0.08);
      }
      if (lowerForm && m.dosageForm && m.dosageForm.toLowerCase().includes(lowerForm)) {
        score = Math.min(0.99, score + 0.05);
      }
      if (lowerCompany && m.manufacturer && m.manufacturer.toLowerCase().includes(lowerCompany)) {
        score = Math.min(0.99, score + 0.05);
      }
      if (lowerActive && m.activeIngredient && m.activeIngredient.toLowerCase().includes(lowerActive)) {
        score = Math.min(0.99, score + 0.06);
      }
      return { ...m, score: Number(score.toFixed(2)), matchReason: "text" };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  const top = scored[0];
  const second = scored[1];
  const isReliable =
    top && top.score >= 0.85 && (!second || top.score - second.score >= 0.12);

  return {
    reliableMatch: isReliable ? top : null,
    isAmbiguous: !isReliable && scored.length > 0,
    matches: scored,
  };
};

/**
 * Unified Confirm & Link Medicine endpoint (Phase 1 & 2):
 * Eliminates the user-facing "Add Existing vs Add New" split.
 * - After employee reviews/edits details (from barcode scan, catalog match, OCR, or manual entry),
 *   links to existing tenant/global medicine if already mapped by ID or barcode, OR creates a new
 *   persisted tenant `MedicineModel` with `catalogRefId` and verified barcode.
 * - NEVER touches inventory/stock/batches.
 * - NEVER generates fake IDs or allows duplicate barcode collisions.
 */
export const confirmAndLinkCatalogMedicine = async (input, user, ip) => {
  const isGlobal = user.role === RoleEnum.SUPER_ADMIN;
  const ownerId = isGlobal ? null : user.ownerId;
  if (!isGlobal && !ownerId) {
    throw ForbiddenException({ message: "Tenant context is required" });
  }

  if (
    input.pricingSource === "barcode_scan" ||
    input.pharmacistDiscountMinor !== undefined ||
    input.pharmacistDiscountPctBps !== undefined
  ) {
    const resolvedPricing = validateScannerItemPricing({
      sellingPriceMinor: input.defaultSellingPriceMinor,
      unitPurchasePriceMinor: input.defaultPurchasePriceMinor,
      pharmacistDiscountMinor: input.pharmacistDiscountMinor,
      pharmacistDiscountType: input.pharmacistDiscountType,
      pharmacistDiscountPctBps: input.pharmacistDiscountPctBps,
    });
    input = {
      ...input,
      defaultSellingPriceMinor: resolvedPricing.sellingPriceMinor,
      defaultPurchasePriceMinor: resolvedPricing.unitPurchasePriceMinor,
      pharmacistDiscountMinor: resolvedPricing.pharmacistDiscountMinor,
      pharmacistDiscountType: resolvedPricing.pharmacistDiscountType,
      pharmacistDiscountPctBps: resolvedPricing.discountPctBps,
    };
  }

  const catalogScope = isGlobal
    ? { scope: MedicineScopeEnum.GLOBAL, ownerId: null }
    : {
        $or: [
          { scope: MedicineScopeEnum.GLOBAL, ownerId: null },
          { scope: MedicineScopeEnum.TENANT, ownerId },
        ],
      };

  const barcodeScope = isGlobal
    ? { ownerId: null }
    : { $or: [{ ownerId: null }, { ownerId }] };

  let normalizedBarcode = undefined;
  let parsedBarcode = null;
  if (input.barcode && input.barcode.trim()) {
    parsedBarcode = parseScannedBarcode(input.barcode.trim());
    if (!parsedBarcode.barcode || parsedBarcode.barcode.length < 3) {
      throw BadRequestException({ message: "Invalid barcode format" });
    }
    normalizedBarcode = parsedBarcode.barcode;
  }

  // Helper: safely apply allowed master-data edits to an existing medicine record
  // Staff without explicit `canEditMedicines: true` may link/attach barcodes but must NOT overwrite existing tenant medicine master fields
  const applyAllowedEditsToExisting = async (existingDoc) => {
    const staffCanEdit =
      !isBranchScopedRole(user.role) ||
      user.permissions?.canEditMedicines === true;
    const canEditMaster =
      staffCanEdit &&
      ((isGlobal && existingDoc.scope === MedicineScopeEnum.GLOBAL) ||
        (!isGlobal &&
          existingDoc.scope === MedicineScopeEnum.TENANT &&
          String(existingDoc.ownerId) === String(ownerId)));

    if (canEditMaster) {
      // Check packaging change guardrail against existing stock/batches
      const packagingRequested =
        input.isStripBased !== undefined ||
        input.stripsPerPack !== undefined ||
        input.packagingType !== undefined ||
        input.unitsPerStrip !== undefined;
      if (packagingRequested) {
        const nextPkg = normalizePackagingInput(input, {
          isStripBased: Boolean(existingDoc.isStripBased),
          stripsPerPack: existingDoc.stripsPerPack ?? 1,
          unitsPerStrip: existingDoc.unitsPerStrip ?? null,
          packagingType: existingDoc.packagingType ?? "whole_pack",
        });
        const structureChanged =
          nextPkg.isStripBased !== Boolean(existingDoc.isStripBased) ||
          nextPkg.stripsPerPack !== (existingDoc.stripsPerPack ?? 1);
        if (structureChanged) {
          const [hasBatch, hasStock] = await Promise.all([
            StockBatchModel.exists({
              medicineId: existingDoc._id,
              remainingQuantity: { $gt: 0 },
              ...(ownerId ? { ownerId } : {}),
            }),
            PharmacyStockModel.exists({
              medicineId: existingDoc._id,
              availableQuantity: { $gt: 0 },
              ...(ownerId ? { ownerId } : {}),
            }),
          ]);
          if (hasBatch || hasStock) {
            throw ConflictException({
              message:
                "Cannot change strip packaging configuration while active stock or batches exist for this medicine. Adjust stock to zero first.",
            });
          }
        }
        existingDoc.isStripBased = nextPkg.isStripBased;
        existingDoc.stripsPerPack = nextPkg.stripsPerPack;
        existingDoc.unitsPerStrip = nextPkg.unitsPerStrip;
        existingDoc.packagingType = nextPkg.packagingType;
      }

      if (input.brandName) existingDoc.brandName = input.brandName;
      if (input.brandNameAr !== undefined) existingDoc.brandNameAr = input.brandNameAr;
      if (input.genericName !== undefined) existingDoc.genericName = input.genericName;
      if (input.activeIngredient !== undefined)
        existingDoc.activeIngredient = input.activeIngredient;
      if (input.concentration !== undefined)
        existingDoc.concentration = input.concentration;
      if (input.dosageForm !== undefined) {
        existingDoc.dosageForm = normalizeDosageForm(input.dosageForm, {
          rejectTube: true,
        });
        existingDoc.dosageFormReviewRequired = false;
      }
      if (input.packageSize !== undefined) existingDoc.packageSize = input.packageSize;
      if (input.manufacturer !== undefined) existingDoc.manufacturer = input.manufacturer;
      if (input.unitOfMeasurement !== undefined)
        existingDoc.unitOfMeasurement = input.unitOfMeasurement;
      if (input.catalogRefId && !existingDoc.catalogRefId) {
        existingDoc.catalogRefId = input.catalogRefId;
      }
      if (input.defaultSellingPriceMinor !== undefined) {
        existingDoc.defaultSellingPriceMinor = input.defaultSellingPriceMinor;
      }
      if (input.defaultStripSellingPriceMinor !== undefined) {
        existingDoc.defaultStripSellingPriceMinor = input.defaultStripSellingPriceMinor;
      }
      if (
        input.defaultPurchasePriceMinor !== undefined &&
        !isBranchScopedRole(user.role)
      ) {
        existingDoc.defaultPurchasePriceMinor = input.defaultPurchasePriceMinor;
      }
      await existingDoc.save();
    } else if (!isGlobal && existingDoc.scope === MedicineScopeEnum.GLOBAL) {
      // For global catalog items, persist tenant commercial overrides without mutating global doc
      const overlay = {};
      if (input.defaultSellingPriceMinor !== undefined) {
        overlay.sellingPriceMinor = input.defaultSellingPriceMinor;
      }
      if (input.defaultStripSellingPriceMinor !== undefined) {
        overlay.stripSellingPriceMinor = input.defaultStripSellingPriceMinor;
      }
      if (
        input.defaultPurchasePriceMinor !== undefined &&
        !isBranchScopedRole(user.role)
      ) {
        overlay.defaultPurchasePriceMinor = input.defaultPurchasePriceMinor;
      }
      if (Object.keys(overlay).length > 0) {
        await TenantMedicineSettingModel.findOneAndUpdate(
          { ownerId, medicineId: existingDoc._id },
          { $set: { ...overlay, updatedBy: user._id } },
          { upsert: true },
        );
      }
    }

    if (normalizedBarcode && existingDoc.barcode !== normalizedBarcode) {
      const candidates = parsedBarcode.lookupCandidates;
      const [dupPrimary, dupAlt] = await Promise.all([
        MedicineModel.findOne({
          _id: { $ne: existingDoc._id },
          barcode: { $in: candidates },
          ...barcodeScope,
        })
          .select("_id brandName")
          .lean(),
        MedicineBarcodeModel.findOne({
          medicineId: { $ne: existingDoc._id },
          barcode: { $in: candidates },
          isActive: { $ne: false },
          ...barcodeScope,
        })
          .select("medicineId")
          .lean(),
      ]);
      if (dupPrimary || dupAlt) {
        throw ConflictException({
          message: "This barcode is already assigned to another medicine",
        });
      }
      const alreadyAlt = await MedicineBarcodeModel.exists({
        medicineId: existingDoc._id,
        barcode: normalizedBarcode,
        ...barcodeScope,
      });
      if (!alreadyAlt) {
        await MedicineBarcodeModel.create({
          medicineId: existingDoc._id,
          ownerId,
          barcode: normalizedBarcode,
          format: parsedBarcode.format,
          barcodeType: BarcodeTypeEnum.PACKAGE,
          packageUnit:
            input.unitOfMeasurement || existingDoc.unitOfMeasurement || "box",
          conversionFactor: existingDoc.isStripBased
            ? existingDoc.stripsPerPack
            : 1,
          source: BarcodeSourceEnum.SCANNER,
          isVerified: true,
          isActive: true,
          createdBy: user._id,
        });
      }
    }
  };

  // 1. If existingMedicineId provided -> verify access & persist allowed edits/barcode
  if (input.existingMedicineId) {
    const existing = await MedicineModel.findOne({
      _id: input.existingMedicineId,
      ...catalogScope,
    });
    if (existing) {
      await applyAllowedEditsToExisting(existing);
      const linkedMed = await getMedicine(existing._id, user);
      const linkedBc = normalizedBarcode ?? existing.barcode ?? null;
      if (linkedBc) {
        await syncBarcodesForInvoiceSafe({
          source: CATALOG_SYNC_SOURCES.INVOICE_PURCHASE,
          entries: [{ barcode: linkedBc, medicine: linkedMed }],
        });
      }
      return {
        action: "linked",
        created: false,
        linkedBarcode: linkedBc,
        medicine: linkedMed,
      };
    }
  }

  // 2. Check if normalizedBarcode already maps to an existing medicine in tenant/global catalog
  if (normalizedBarcode) {
    const candidates = parsedBarcode.lookupCandidates;
    const altHit = await MedicineBarcodeModel.findOne({
      barcode: { $in: candidates },
      isActive: { $ne: false },
      ...barcodeScope,
    })
      .select("medicineId")
      .lean();
    const primaryHit = await MedicineModel.findOne({
      $and: [
        catalogScope,
        {
          $or: [
            { barcode: { $in: candidates } },
            ...(altHit ? [{ _id: altHit.medicineId }] : []),
          ],
        },
      ],
    });

    if (primaryHit) {
      await applyAllowedEditsToExisting(primaryHit);
      const reusedMed = await getMedicine(primaryHit._id, user);
      const reusedBc = normalizedBarcode ?? primaryHit.barcode ?? null;
      if (reusedBc) {
        await syncBarcodesForInvoiceSafe({
          source: CATALOG_SYNC_SOURCES.INVOICE_PURCHASE,
          entries: [{ barcode: reusedBc, medicine: reusedMed }],
        });
      }
      return {
        action: "existing_barcode_reused",
        created: false,
        linkedBarcode: reusedBc,
        medicine: reusedMed,
      };
    }
  }

  // 3. Check if already linked by catalogRefId for this tenant (prevents duplicates when barcode absent)
  if (!isGlobal && input.catalogRefId) {
    const byCatalogRef = await MedicineModel.findOne({
      scope: MedicineScopeEnum.TENANT,
      ownerId,
      catalogRefId: input.catalogRefId,
      status: MedicineStatusEnum.ACTIVE,
    });
    if (byCatalogRef) {
      await applyAllowedEditsToExisting(byCatalogRef);
      return {
        action: "existing_catalog_reused",
        created: false,
        linkedBarcode: normalizedBarcode ?? byCatalogRef.barcode ?? null,
        medicine: await getMedicine(byCatalogRef._id, user),
      };
    }
  }

  // 4. Create new persisted tenant (or global) MedicineModel — NEVER modifies stock!
  const normalizedDosageForm =
    input.dosageForm !== undefined
      ? normalizeDosageForm(input.dosageForm, { rejectTube: true })
      : undefined;
  let catalogDefaults = classifyMedicinePackaging({
    nameEn: input.brandName,
    nameAr: input.brandNameAr,
    dosageForm: normalizedDosageForm,
    units: 1,
  });
  if (input.catalogRefId) {
    const rawRefDoc = await MedicineCatalogModel.findById(input.catalogRefId)
      .select(
        "nameEn nameAr dosageForm unitsPerPackage isStripBased stripsPerPack packagingType name arabic units",
      )
      .lean();
    if (rawRefDoc) {
      const refDoc = normalizeCatalogReadRecord(rawRefDoc);
      catalogDefaults = classifyMedicinePackaging({
        nameEn: refDoc.nameEn,
        nameAr: refDoc.nameAr,
        dosageForm: normalizedDosageForm || refDoc.dosageForm,
        units: refDoc.unitsPerPackage ?? 1,
      });
    }
  }
  const normalizedPkg = normalizePackagingInput(input, catalogDefaults);

  let created;
  try {
    created = await runInTransaction(async (session) => {
      const [med] = await MedicineModel.create(
        [
          {
            scope: isGlobal ? MedicineScopeEnum.GLOBAL : MedicineScopeEnum.TENANT,
            ownerId,
            catalogRefId: input.catalogRefId ?? null,
            brandName: input.brandName,
            brandNameAr: input.brandNameAr,
            genericName: input.genericName,
            barcode: normalizedBarcode,
            manufacturer: input.manufacturer,
            activeIngredient: input.activeIngredient,
            concentration: input.concentration,
            dosageForm: normalizedDosageForm,
            packageSize: input.packageSize,
            unitOfMeasurement: input.unitOfMeasurement || "box",
            isStripBased: normalizedPkg.isStripBased,
            stripsPerPack: normalizedPkg.stripsPerPack,
            unitsPerStrip: normalizedPkg.unitsPerStrip,
            packagingType: normalizedPkg.packagingType,
            dataSource: input.catalogRefId
              ? MedicineDataSourceEnum.VERIFIED_LOCAL
              : MedicineDataSourceEnum.MANUAL,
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
              sellingPriceMinor: input.defaultSellingPriceMinor ?? 0,
              stripSellingPriceMinor: input.defaultStripSellingPriceMinor ?? null,
              defaultPurchasePriceMinor: input.defaultPurchasePriceMinor ?? 0,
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
        newValues: {
          brandName: med.brandName,
          barcode: med.barcode,
          catalogRefId: input.catalogRefId ?? null,
          isStripBased: normalizedPkg.isStripBased,
          stripsPerPack: normalizedPkg.stripsPerPack,
        },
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

  const savedMedicine = await getMedicine(created._id, user);
  if (normalizedBarcode) {
    await syncBarcodesForInvoiceSafe({
      source: CATALOG_SYNC_SOURCES.INVOICE_PURCHASE,
      entries: [{ barcode: normalizedBarcode, medicine: savedMedicine }],
    });
  }

  return {
    action: "created",
    created: true,
    linkedBarcode: normalizedBarcode ?? null,
    medicine: savedMedicine,
  };
};
