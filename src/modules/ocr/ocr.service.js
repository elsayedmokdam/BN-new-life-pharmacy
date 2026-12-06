import {
  ActivityActionEnum,
  FileCategoryEnum,
  MedicineStatusEnum,
  OcrJobStatusEnum,
} from "../../common/enum/index.js";
import {
  ForbiddenException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { escapeRegex } from "../../common/utils/index.js";
import {
  MedicineBarcodeModel,
  MedicineModel,
  OcrJobModel,
  SubscriptionModel,
  SupplierModel,
} from "../../DB/models/index.js";
import { assertBranchAccess } from "../../middleware/authorization.middleware.js";
import { savePrivateFile } from "../../middleware/uploadFiles.middleware.js";
import { parseScannedBarcode } from "../medicine/barcode.parser.js";
import { matchReferenceCatalogForOcr } from "../catalog/catalog.service.js";
import { getPlatformSettings } from "../settings/settings.service.js";
import { extractInvoiceWithOcr } from "./ocr.provider.js";

const NEAR_EXPIRY_MS = 90 * 86_400_000;

/**
 * Multi-signal medicine matching for OCR invoice items:
 * 1. Exact barcode match (primary or active alternative barcode) -> score 1.0
 * 2. Exact / partial match on brandName, brandNameAr, genericName, alternativeNames,
 *    activeIngredient, and concentration -> ranked candidates (up to 5).
 *
 * Safety rule: NEVER auto-select an ambiguous/uncertain medicine.
 */
const matchMedicineCandidatesForTenant = async (item, ownerId) => {
  const catalogScope = {
    status: MedicineStatusEnum.ACTIVE,
    $or: [
      { scope: "global", ownerId: null },
      { scope: "tenant", ownerId },
    ],
  };

  // 1. Barcode match first
  if (item.barcode) {
    const parsed = parseScannedBarcode(item.barcode);
    const candidates = parsed.lookupCandidates;
    if (candidates.length) {
      const alt = await MedicineBarcodeModel.find({
        barcode: { $in: candidates },
        isActive: { $ne: false },
        $or: [{ ownerId: null }, { ownerId }],
      })
        .select("medicineId")
        .lean();
      const barcodeMed = await MedicineModel.findOne({
        $and: [
          catalogScope,
          {
            $or: [
              { barcode: { $in: candidates } },
              ...(alt.length
                ? [{ _id: { $in: alt.map((a) => a.medicineId) } }]
                : []),
            ],
          },
        ],
      })
        .select(
          "brandName brandNameAr genericName barcode concentration dosageForm manufacturer defaultSellingPriceMinor",
        )
        .lean();
      if (barcodeMed) {
        return {
          autoMatched: barcodeMed,
          ambiguousMatch: false,
          matchCandidates: [
            {
              medicineId: barcodeMed._id,
              brandName: barcodeMed.brandName,
              brandNameAr: barcodeMed.brandNameAr,
              concentration: barcodeMed.concentration,
              dosageForm: barcodeMed.dosageForm,
              barcode: barcodeMed.barcode,
              score: 1.0,
              matchReason: "barcode",
            },
          ],
        };
      }
    }
  }

  // 2. Text matching on Arabic/English names, active ingredient, strength
  const rawName = String(item.extractedName ?? "").trim();
  const terms = [
    rawName.split(/\s+/)[0],
    item.activeIngredient ? String(item.activeIngredient).split(/\s+/)[0] : "",
  ].filter((t) => t && t.length >= 2);

  if (!terms.length) {
    return { autoMatched: null, ambiguousMatch: false, matchCandidates: [] };
  }

  const orClauses = terms.flatMap((t) => {
    const rx = new RegExp(escapeRegex(t), "i");
    return [
      { brandName: rx },
      { brandNameAr: rx },
      { genericName: rx },
      { alternativeNames: rx },
      { activeIngredient: rx },
    ];
  });

  const rows = await MedicineModel.find({
    $and: [catalogScope, { $or: orClauses }],
  })
    .select(
      "brandName brandNameAr genericName alternativeNames activeIngredient barcode concentration dosageForm manufacturer defaultSellingPriceMinor",
    )
    .limit(15)
    .lean();

  if (!rows.length) {
    return { autoMatched: null, ambiguousMatch: false, matchCandidates: [] };
  }

  const lowerName = rawName.toLowerCase();
  const lowerStrength = String(item.strength ?? "").trim().toLowerCase();
  const lowerIngredient = String(item.activeIngredient ?? "").trim().toLowerCase();

  const scored = rows
    .map((m) => {
      let score = 0.4;
      const bn = (m.brandName ?? "").toLowerCase();
      const bna = (m.brandNameAr ?? "").toLowerCase();
      const gn = (m.genericName ?? "").toLowerCase();
      const ing = (m.activeIngredient ?? "").toLowerCase();
      const conc = (m.concentration ?? "").toLowerCase();

      if (bn === lowerName || (bna && bna === lowerName)) {
        score = 0.95;
      } else if (gn && gn === lowerName) {
        score = 0.88;
      } else if (
        (bn && (bn.includes(lowerName) || lowerName.includes(bn))) ||
        (bna && (bna.includes(lowerName) || lowerName.includes(bna)))
      ) {
        score = 0.78;
      }

      if (lowerStrength && conc && (conc.includes(lowerStrength) || lowerStrength.includes(conc))) {
        score = Math.min(0.99, score + 0.08);
      }
      if (lowerIngredient && ing && ing.includes(lowerIngredient)) {
        score = Math.min(0.99, score + 0.06);
      }

      return {
        med: m,
        score: Number(score.toFixed(2)),
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);

  const top = scored[0];
  const second = scored[1];
  const isClearWinner =
    top.score >= 0.9 && (!second || top.score - second.score >= 0.12);

  return {
    autoMatched: isClearWinner ? top.med : null,
    ambiguousMatch: !isClearWinner && scored.length > 0,
    matchCandidates: scored.map(({ med, score }) => ({
      medicineId: med._id,
      brandName: med.brandName,
      brandNameAr: med.brandNameAr,
      concentration: med.concentration,
      dosageForm: med.dosageForm,
      barcode: med.barcode,
      score,
      matchReason: score >= 0.9 ? "exact_name" : "fuzzy_name",
    })),
  };
};

const checkAndIncrementOcrQuota = async (ownerId) => {
  const periodKey = new Date().toISOString().slice(0, 7);
  const sub = await SubscriptionModel.findOne({ ownerId }).sort({
    createdAt: -1,
  });
  if (!sub) return;
  if (sub.quotaPeriodKey !== periodKey) {
    sub.quotaPeriodKey = periodKey;
    sub.ocrUsedThisMonth = 0;
    sub.prescriptionAiUsedThisMonth = 0;
    sub.whatsappUsedThisMonth = 0;
  }
  const quota = sub.planSnapshot?.monthlyOcrQuota ?? 100;
  if (quota > 0 && sub.ocrUsedThisMonth >= quota) {
    throw ForbiddenException({
      message: `Monthly AI OCR quota (${quota}) has been reached for your subscription plan`,
    });
  }
  sub.ocrUsedThisMonth += 1;
  await sub.save();
};

export const createOcrJob = async ({ branchId }, file, user, ip) => {
  const platform = await getPlatformSettings();
  if (!platform.ocrGloballyEnabled) {
    throw ForbiddenException({ message: "AI OCR is currently disabled" });
  }
  await assertBranchAccess(user, branchId, { requireActive: true });
  await checkAndIncrementOcrQuota(user.ownerId);

  const savedFile = await savePrivateFile({
    file,
    category: FileCategoryEnum.PURCHASE_INVOICE,
    subDir: "invoices",
    ownerId: user.ownerId,
    uploadedBy: user._id,
  });

  const [job] = await OcrJobModel.create([
    {
      ownerId: user.ownerId,
      branchId,
      fileId: savedFile._id,
      provider: "pending",
      status: OcrJobStatusEnum.PROCESSING,
      createdBy: user._id,
    },
  ]);

  try {
    const extraction = await extractInvoiceWithOcr({
      buffer: file.buffer,
      mimeType: file.mimeType,
      originalName: file.originalName,
    });

    // Match supplier & catalog medicines (NEVER updates inventory)
    let matchedSupplier = null;
    if (extraction.header.supplierName) {
      matchedSupplier = await SupplierModel.findOne({
        ownerId: user.ownerId,
        name: new RegExp(escapeRegex(extraction.header.supplierName), "i"),
      })
        .select("_id name")
        .lean();
    }

    const nowMs = Date.now();
    const todayIso = new Date(nowMs).toISOString().slice(0, 10);
    const warnings = [...extraction.warnings];
    const seenKeys = new Set();

    const enrichedItems = await Promise.all(
      extraction.items.map(async (item, idx) => {
        const [{ autoMatched, ambiguousMatch, matchCandidates }, refResult] =
          await Promise.all([
            matchMedicineCandidatesForTenant(item, user.ownerId),
            matchReferenceCatalogForOcr({
              barcode: item.barcode,
              extractedName: item.extractedName,
              activeIngredient: item.activeIngredient,
              strength: item.strength,
              dosageForm: item.dosageForm,
              manufacturer: item.manufacturer,
            }),
          ]);

        const missingFields = [];
        if (!item.extractedName) missingFields.push("medicineName");
        if (!item.unitPurchasePriceMinor) missingFields.push("unitPurchasePrice");
        if (!item.batchNumber) missingFields.push("batchNumber");
        if (!item.expiryDate) missingFields.push("expiryDate");

        let isExpired = false;
        let isNearExpiry = false;
        if (item.expiryDate && /^\d{4}-\d{2}-\d{2}$/.test(item.expiryDate)) {
          const expMs = new Date(`${item.expiryDate}T00:00:00Z`).getTime();
          if (item.expiryDate <= todayIso) {
            isExpired = true;
            warnings.push(
              `Item #${idx + 1} (${item.extractedName || "unknown"}) has an expired date (${item.expiryDate})`,
            );
          } else if (expMs - nowMs <= NEAR_EXPIRY_MS) {
            isNearExpiry = true;
            warnings.push(
              `Item #${idx + 1} (${item.extractedName || "unknown"}) expires within 90 days (${item.expiryDate})`,
            );
          }
        }

        const dedupKey = autoMatched
          ? `med:${autoMatched._id}:${item.batchNumber || ""}`
          : `name:${(item.extractedName || "").toLowerCase()}:${item.batchNumber || ""}`;
        const duplicateItem = Boolean(item.extractedName) && seenKeys.has(dedupKey);
        if (item.extractedName) seenKeys.add(dedupKey);
        if (duplicateItem) {
          warnings.push(`Possible duplicate item #${idx + 1}: ${item.extractedName}`);
        }

        const hasRefMatch = Boolean(refResult.reliableMatch || refResult.matches.length);
        const unrecognized = !autoMatched && matchCandidates.length === 0 && !hasRefMatch;
        const effectiveAmbiguous =
          !autoMatched && (ambiguousMatch || refResult.isAmbiguous);
        if (unrecognized) {
          warnings.push(`Unrecognized medicine on item #${idx + 1}: ${item.extractedName}`);
        } else if (effectiveAmbiguous) {
          warnings.push(
            `Ambiguous medicine match on item #${idx + 1} (${item.extractedName}) — manual review required`,
          );
        }

        return {
          ...item,
          matchedMedicineId: autoMatched?._id ?? null,
          matchedMedicineName: autoMatched?.brandName ?? null,
          matchCandidates,
          catalogMatch: refResult.reliableMatch ?? null,
          catalogMatches: refResult.matches ?? [],
          needsReviewConfirm: !autoMatched,
          ambiguousMatch: effectiveAmbiguous,
          unrecognized,
          duplicateItem,
          isExpired,
          isNearExpiry,
          missingFields,
          lowConfidence:
            item.nameConfidence < 0.7 ||
            item.priceConfidence < 0.7 ||
            item.quantityConfidence < 0.7 ||
            effectiveAmbiguous ||
            unrecognized ||
            isExpired,
        };
      }),
    );

    const calculatedTotalMinor = enrichedItems.reduce((sum, it) => {
      const gross = it.quantity * it.unitPurchasePriceMinor;
      const disc = Math.round((gross * (it.discountValue ?? 0)) / 10000);
      return sum + (gross - disc);
    }, 0);

    const stated = extraction.header.statedTotalMinor ?? 0;
    if (stated > 0 && Math.abs(stated - calculatedTotalMinor) > 100) {
      warnings.push(
        `Calculated total (${(calculatedTotalMinor / 100).toFixed(2)}) differs from invoice stated total (${(stated / 100).toFixed(2)})`,
      );
    }

    job.provider = extraction.provider;
    job.status = OcrJobStatusEnum.COMPLETED;
    job.extractedHeader = {
      ...extraction.header,
      matchedSupplierId: matchedSupplier?._id ?? null,
      matchedSupplierName: matchedSupplier?.name ?? null,
      calculatedTotalMinor,
    };
    job.extractedItems = enrichedItems;
    job.overallConfidence = extraction.overallConfidence;
    job.warnings = [...new Set(warnings)];
    job.rawResponse = extraction.raw;
    job.completedAt = new Date();
    await job.save();

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId,
      action: ActivityActionEnum.OCR_JOB_CREATED,
      entityType: "ocr_job",
      entityId: job._id,
      newValues: {
        fileId: savedFile._id,
        provider: job.provider,
        itemsCount: enrichedItems.length,
        overallConfidence: job.overallConfidence,
      },
      ip,
    });

    const out = job.toObject();
    delete out.rawResponse;
    return {
      ...out,
      file: {
        _id: savedFile._id,
        originalName: savedFile.originalName,
        mimeType: savedFile.mimeType,
        size: savedFile.size,
      },
    };
  } catch (err) {
    job.status = OcrJobStatusEnum.FAILED;
    job.errorMessage = err.message;
    await job.save();
    throw err;
  }
};

export const getOcrJob = async (id, user) => {
  const job = await OcrJobModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  })
    .populate("fileId", "originalName mimeType size")
    .lean();
  if (!job) throw NotFoundException({ message: "OCR job not found" });
  await assertBranchAccess(user, job.branchId, { requireActive: false });
  return job;
};
