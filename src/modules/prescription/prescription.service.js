import { existsSync } from "node:fs";
import { unlink } from "node:fs/promises";
import {
  ActivityActionEnum,
  FileCategoryEnum,
  MedicineStatusEnum,
  PrescriptionItemStatusEnum,
  PrescriptionScanStatusEnum,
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
import { toObjectId } from "../../common/utils/index.js";
import { NODE_ENV } from "../../config.js";
import {
  FileModel,
  MedicineModel,
  PharmacyStockModel,
  PrescriptionScanModel,
  SubscriptionModel,
  TenantMedicineSettingModel,
} from "../../DB/models/index.js";
import { assertBranchAccess } from "../../middleware/authorization.middleware.js";
import {
  resolvePrivateFilePath,
  savePrivateFile,
} from "../../middleware/uploadFiles.middleware.js";
import {
  evaluateNearExpiry,
  previewFefoBatches,
} from "../accounting/fefo.service.js";
import { resolveEffectiveStripPriceMinor } from "../medicine/packaging.util.js";
import {
  isGeminiVisionConfigured,
  runGeminiStructuredVision,
} from "../ocr/ocr.provider.js";
import { getTenantSettings } from "../settings/settings.service.js";
import { matchPrescriptionItemsToInventory } from "./prescription.matcher.js";
import {
  normalizePrescriptionExtraction,
  PRESCRIPTION_EXTRACTION_PROMPT,
  PRESCRIPTION_RESPONSE_SCHEMA,
} from "./prescription.prompt.js";

export const PRESCRIPTION_IMAGE_RETENTION_DAYS = Math.max(
  1,
  parseInt(process.env.PRESCRIPTION_IMAGE_RETENTION_DAYS ?? "30", 10) || 30,
);

const AI_TIMEOUT_MS = 35_000;

/**
 * Checks whether the pharmacy tenant still has remaining monthly AI prescription scans
 * WITHOUT incrementing yet (so failed attempts / retries never consume quota).
 */
export const assertPrescriptionQuotaAvailable = async (ownerId) => {
  const periodKey = new Date().toISOString().slice(0, 7);
  const sub = await SubscriptionModel.findOne({ ownerId }).sort({
    createdAt: -1,
  });
  if (!sub) return null;

  const quota = sub.planSnapshot?.monthlyPrescriptionAiQuota ?? 150;
  const used =
    sub.quotaPeriodKey === periodKey ? (sub.prescriptionAiUsedThisMonth ?? 0) : 0;

  if (quota > 0 && used >= quota) {
    throw ForbiddenException({
      message: `Monthly AI prescription scan quota (${quota}) has been reached for your subscription plan`,
      issues: { code: "PRESCRIPTION_QUOTA_EXCEEDED", quota, used },
    });
  }
  return sub;
};

/**
 * Atomically charges exactly 1 AI prescription scan AFTER a successful extraction.
 * Guarded by `quotaCharged` on the scan document so retries can never double-charge.
 */
export const chargePrescriptionQuotaOnce = async (ownerId, scanId) => {
  const claimed = await PrescriptionScanModel.findOneAndUpdate(
    { _id: scanId, quotaCharged: { $ne: true } },
    { $set: { quotaCharged: true } },
    { new: true },
  );
  if (!claimed) return;

  const periodKey = new Date().toISOString().slice(0, 7);
  const sub = await SubscriptionModel.findOne({ ownerId }).sort({
    createdAt: -1,
  });
  if (!sub) return;

  if (sub.quotaPeriodKey !== periodKey) {
    sub.quotaPeriodKey = periodKey;
    sub.ocrUsedThisMonth = 0;
    sub.prescriptionAiUsedThisMonth = 1;
    sub.whatsappUsedThisMonth = 0;
  } else {
    sub.prescriptionAiUsedThisMonth = (sub.prescriptionAiUsedThisMonth ?? 0) + 1;
  }
  await sub.save();
};

const runPrescriptionVisionWithTimeout = async ({
  buffer,
  mimeType,
  originalName,
}) => {
  if (!isGeminiVisionConfigured()) {
    if (NODE_ENV === "production") {
      throw BadRequestException({
        message: "AI prescription vision provider is not configured",
        extra: { code: "AI_PROVIDER_NOT_CONFIGURED" },
      });
    }
    const baseName = String(originalName ?? "")
      .replace(/\.[^.]+$/, "")
      .replace(/[_-]+/g, " ")
      .trim();
    return {
      provider: NODE_ENV === "test" ? "test-prescription-ai" : "fallback-prescription-ai",
      parsed: {
        header: {
          patientName: { value: null, confidence: 0 },
          doctorName: { value: null, confidence: 0 },
          prescriptionDate: { value: null, confidence: 0 },
          notes: { value: null, confidence: 0 },
        },
        items: baseName
          ? [
              {
                originalText: baseName,
                recognizedName: baseName,
                activeIngredient: null,
                strength: null,
                dosageForm: null,
                quantity: 1,
                dosageInstructions: null,
                frequency: null,
                duration: null,
                additionalInstructions: null,
                confidence: 0.6,
              },
            ]
          : [],
        overallConfidence: baseName ? 0.6 : 0.2,
        warnings: [
          "GEMINI_API_KEY is not configured; non-production fallback extraction returned for manual review.",
        ],
      },
    };
  }

  let timer;
  try {
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error("AI prescription recognition timed out. Please retry.");
        err.cause = { status: 504, code: "AI_PROVIDER_TIMEOUT" };
        reject(err);
      }, AI_TIMEOUT_MS);
    });
    return await Promise.race([
      runGeminiStructuredVision({
        buffer,
        mimeType,
        prompt: PRESCRIPTION_EXTRACTION_PROMPT,
        responseSchema: PRESCRIPTION_RESPONSE_SCHEMA,
        tag: "Gemini Prescription AI",
      }),
      timeoutPromise,
    ]);
  } finally {
    clearTimeout(timer);
  }
};

const serializeScan = (scanDoc, fileMeta = null) => {
  const obj = scanDoc.toObject ? scanDoc.toObject() : { ...scanDoc };
  return {
    ...obj,
    ...(fileMeta ? { file: fileMeta } : {}),
  };
};

/**
 * Uploads a prescription image, runs AI extraction, matches medicines against
 * pharmacy catalog + current branch FEFO inventory, and returns a reviewable
 * prescription session. NEVER creates a SalesInvoice or deducts/reserves stock!
 */
export const scanPrescription = async (
  { branchId, idempotencyKey },
  file,
  user,
  ip,
) => {
  await assertBranchAccess(user, branchId, { requireActive: true });
  if (!file?.buffer) {
    throw BadRequestException({ message: "Prescription image file is required" });
  }

  // Idempotency retry protection: return existing successful scan without consuming quota
  if (idempotencyKey) {
    const existing = await PrescriptionScanModel.findOne({
      createdBy: user._id,
      idempotencyKey,
      status: { $ne: PrescriptionScanStatusEnum.FAILED },
    }).lean();
    if (existing) {
      return existing;
    }
  }

  // Check monthly quota BEFORE invoking AI (does not decrement on failure)
  await assertPrescriptionQuotaAvailable(user.ownerId);

  const savedFile = await savePrivateFile({
    file,
    category: FileCategoryEnum.PRESCRIPTION,
    subDir: "prescriptions",
    ownerId: user.ownerId,
    uploadedBy: user._id,
  });

  const now = new Date();
  const imageExpiresAt = new Date(
    now.getTime() + PRESCRIPTION_IMAGE_RETENTION_DAYS * 86_400_000,
  );

  const [scan] = await PrescriptionScanModel.create([
    {
      ownerId: user.ownerId,
      branchId,
      fileId: savedFile._id,
      imageExpiresAt,
      provider: "pending",
      status: PrescriptionScanStatusEnum.PROCESSING,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      createdBy: user._id,
    },
  ]);

  try {
    const { provider, parsed } = await runPrescriptionVisionWithTimeout({
      buffer: file.buffer,
      mimeType: file.mimeType,
      originalName: file.originalName,
    });

    const normalized = normalizePrescriptionExtraction(parsed);
    const settings = await getTenantSettings(user.ownerId);

    const matchedItems = await matchPrescriptionItemsToInventory({
      ownerId: user.ownerId,
      branchId,
      extractedItems: normalized.items,
      timezone: settings.timezone,
    });

    scan.provider = provider;
    scan.status = PrescriptionScanStatusEnum.READY_FOR_REVIEW;
    scan.extractedHeader = normalized.header;
    scan.reviewedHeader = {
      patientName: normalized.header.patientName.value,
      doctorName: normalized.header.doctorName.value,
      prescriptionDate: normalized.header.prescriptionDate.value,
      notes: normalized.header.notes.value,
    };
    scan.items = matchedItems;
    scan.overallConfidence = normalized.overallConfidence;
    scan.warnings = normalized.warnings;
    await scan.save();

    // Charge 1 monthly scan ONLY after successful AI extraction
    await chargePrescriptionQuotaOnce(user.ownerId, scan._id);

    // Privacy-safe audit log (ZERO patient/doctor PII!)
    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId,
      action: ActivityActionEnum.PRESCRIPTION_SCANNED,
      entityType: "prescription_scan",
      entityId: scan._id,
      newValues: {
        provider,
        itemsCount: matchedItems.length,
        availableCount: matchedItems.filter(
          (i) => i.matchStatus === PrescriptionItemStatusEnum.AVAILABLE,
        ).length,
        needsReviewCount: matchedItems.filter(
          (i) => i.matchStatus === PrescriptionItemStatusEnum.NEEDS_REVIEW,
        ).length,
        overallConfidence: scan.overallConfidence,
      },
      ip,
    });

    return serializeScan(scan, {
      _id: savedFile._id,
      originalName: savedFile.originalName,
      mimeType: savedFile.mimeType,
      size: savedFile.size,
    });
  } catch (err) {
    scan.status = PrescriptionScanStatusEnum.FAILED;
    scan.errorMessage = err?.message || "Prescription AI processing failed";
    // Remove idempotencyKey from failed scan so user can retry cleanly with same/new key
    scan.idempotencyKey = undefined;
    await scan.save();

    const causeStatus = err?.cause?.status;
    if (causeStatus === 429) {
      throw BadRequestException({
        message: "AI provider rate limit reached. Please wait a moment and retry.",
        extra: { code: "AI_RATE_LIMITED", retryable: true },
      });
    }
    if (causeStatus === 503 || causeStatus === 504) {
      throw BadRequestException({
        message: err.message || "AI prescription service temporarily unavailable. Please retry.",
        extra: { code: err?.cause?.code || "AI_PROVIDER_UNAVAILABLE", retryable: true },
      });
    }
    throw err;
  }
};

export const getPrescriptionScan = async (id, user) => {
  const scan = await PrescriptionScanModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  }).lean();
  if (!scan) throw NotFoundException({ message: "Prescription scan not found" });
  await assertBranchAccess(user, scan.branchId, { requireActive: false });
  return scan;
};

/**
 * Saves pharmacist corrections & manual catalog selections distinctly from
 * immutable `aiExtracted` output, re-checking branch availability for any
 * manually chosen medicine. NEVER deducts or reserves stock!
 */
export const reviewPrescriptionScan = async (id, input, user, ip) => {
  const scan = await PrescriptionScanModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!scan) throw NotFoundException({ message: "Prescription scan not found" });
  await assertBranchAccess(user, scan.branchId, { requireActive: true });

  if (scan.status === PrescriptionScanStatusEnum.INVOICED || scan.salesInvoiceId) {
    throw ConflictException({
      message: "This prescription has already been converted to a sales invoice",
    });
  }

  if (input.reviewedHeader) {
    scan.reviewedHeader = {
      patientName:
        input.reviewedHeader.patientName !== undefined
          ? input.reviewedHeader.patientName
          : scan.reviewedHeader?.patientName ?? null,
      doctorName:
        input.reviewedHeader.doctorName !== undefined
          ? input.reviewedHeader.doctorName
          : scan.reviewedHeader?.doctorName ?? null,
      prescriptionDate:
        input.reviewedHeader.prescriptionDate !== undefined
          ? input.reviewedHeader.prescriptionDate
          : scan.reviewedHeader?.prescriptionDate ?? null,
      notes:
        input.reviewedHeader.notes !== undefined
          ? input.reviewedHeader.notes
          : scan.reviewedHeader?.notes ?? null,
    };
  }

  const settings = await getTenantSettings(user.ownerId);
  const patchByLineId = new Map(input.items.map((it) => [it.lineId, it]));
  let editedLinesCount = 0;

  // Batch-load any manually selected medicines
  const selectedIds = [
    ...new Set(
      input.items
        .map((it) => it.selectedMedicineId)
        .filter(Boolean)
        .map(String),
    ),
  ];

  const [meds, stocks, tenantSettings] = selectedIds.length
    ? await Promise.all([
        MedicineModel.find({
          _id: { $in: selectedIds },
          status: MedicineStatusEnum.ACTIVE,
          $or: [
            { scope: "global", ownerId: null },
            { scope: "tenant", ownerId: user.ownerId },
          ],
        })
          .select(
            "_id brandName brandNameAr genericName activeIngredient concentration dosageForm barcode isStripBased stripsPerPack defaultSellingPriceMinor defaultStripSellingPriceMinor",
          )
          .lean(),
        PharmacyStockModel.find({
          ownerId: user.ownerId,
          branchId: scan.branchId,
          medicineId: { $in: selectedIds },
        }).lean(),
        TenantMedicineSettingModel.find({
          ownerId: user.ownerId,
          medicineId: { $in: selectedIds },
        }).lean(),
      ])
    : [[], [], []];

  const medMap = new Map(meds.map((m) => [String(m._id), m]));
  const stockMap = new Map(stocks.map((s) => [String(s.medicineId), s]));
  const tsMap = new Map(tenantSettings.map((t) => [String(t.medicineId), t]));

  for (const line of scan.items) {
    const patch = patchByLineId.get(line.lineId);
    if (!patch) continue;

    const editedFields = new Set(line.editedFields || []);

    if (
      patch.editedMedicineName !== undefined &&
      patch.editedMedicineName !== line.editedMedicineName
    ) {
      line.editedMedicineName = patch.editedMedicineName;
      editedFields.add("medicineName");
    }
    if (
      patch.editedDosageInstructions !== undefined &&
      patch.editedDosageInstructions !== line.editedDosageInstructions
    ) {
      line.editedDosageInstructions = patch.editedDosageInstructions;
      editedFields.add("dosageInstructions");
    }
    if (
      patch.approvedQuantity !== undefined &&
      patch.approvedQuantity !== line.approvedQuantity
    ) {
      line.approvedQuantity = patch.approvedQuantity;
      editedFields.add("quantity");
    }
    if (
      patch.approvedSaleUnit !== undefined &&
      patch.approvedSaleUnit !== line.approvedSaleUnit
    ) {
      line.approvedSaleUnit = patch.approvedSaleUnit;
      editedFields.add("saleUnit");
    }

    if (patch.selectedMedicineId !== undefined) {
      const prevId = line.selectedMedicineId
        ? String(line.selectedMedicineId)
        : null;
      const nextId = patch.selectedMedicineId
        ? String(patch.selectedMedicineId)
        : null;
      if (nextId !== prevId) editedFields.add("selectedMedicineId");

      if (!nextId) {
        line.selectedMedicineId = null;
        line.approvedForInvoice = false;
        line.matchStatus = PrescriptionItemStatusEnum.NOT_FOUND;
      } else {
        const med = medMap.get(nextId);
        if (!med) {
          throw BadRequestException({
            message: "Selected medicine was not found in active catalog",
          });
        }
        const fefo = await previewFefoBatches({
          ownerId: user.ownerId,
          branchId: toObjectId(scan.branchId),
          medicineId: med._id,
          requestedQty: 1,
          timezone: settings.timezone,
        });
        const st = stockMap.get(nextId);
        const ts = tsMap.get(nextId);
        const isStripBased = Boolean(med.isStripBased);
        const stripsPerPack = isStripBased
          ? Math.max(2, med.stripsPerPack ?? 2)
          : 1;
        const sellingPriceMinor =
          st?.sellingPriceMinor ||
          ts?.sellingPriceMinor ||
          med.defaultSellingPriceMinor ||
          0;
        const stripSellingPriceMinor = resolveEffectiveStripPriceMinor({
          packSellingPriceMinor: sellingPriceMinor,
          stripsPerPack,
          branchStripPriceMinor: st?.stripSellingPriceMinor ?? null,
          tenantStripPriceMinor: ts?.stripSellingPriceMinor ?? null,
          medStripPriceMinor: med.defaultStripSellingPriceMinor ?? null,
        });

        line.selectedMedicineId = med._id;
        line.matchStatus =
          fefo.availableQuantity > 0
            ? PrescriptionItemStatusEnum.AVAILABLE
            : PrescriptionItemStatusEnum.OUT_OF_STOCK;

        // Ensure chosen medicine appears in candidates list with live stock
        const candObj = {
          medicineId: med._id,
          brandName: med.brandName,
          brandNameAr: med.brandNameAr ?? null,
          genericName: med.genericName ?? null,
          activeIngredient: med.activeIngredient ?? null,
          concentration: med.concentration ?? null,
          dosageForm: med.dosageForm ?? null,
          barcode: med.barcode ?? null,
          isStripBased,
          stripsPerPack,
          sellingPriceMinor,
          stripSellingPriceMinor,
          availableQuantity: fefo.availableQuantity,
          score: 1,
          matchReasons: ["pharmacist_selected"],
          mismatchWarnings: [],
        };
        const existingIdx = line.candidates.findIndex(
          (c) => String(c.medicineId) === nextId,
        );
        if (existingIdx >= 0) {
          line.candidates[existingIdx] = candObj;
        } else {
          line.candidates.unshift(candObj);
        }
      }
    }

    if (patch.approvedForInvoice !== undefined) {
      if (
        patch.approvedForInvoice &&
        line.matchStatus !== PrescriptionItemStatusEnum.AVAILABLE
      ) {
        throw BadRequestException({
          message:
            "Only available medicines with sellable stock can be approved for the sales invoice",
        });
      }
      line.approvedForInvoice = patch.approvedForInvoice;
    }

    if (editedFields.size > 0) {
      line.pharmacistEdited = true;
      line.editedFields = [...editedFields];
      editedLinesCount += 1;
    }
  }

  scan.status = PrescriptionScanStatusEnum.REVIEWED;
  scan.reviewedBy = user._id;
  scan.reviewedAt = new Date();
  await scan.save();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: scan.branchId,
    action: ActivityActionEnum.PRESCRIPTION_REVIEWED,
    entityType: "prescription_scan",
    entityId: scan._id,
    newValues: {
      editedLinesCount,
      approvedCount: scan.items.filter((i) => i.approvedForInvoice).length,
    },
    ip,
  });

  return scan.toObject();
};

/**
 * Confirms pharmacist-approved prescription medicines for transfer into the POS
 * draft cart. Re-checks live FEFO branch stock and pricing WITHOUT deducting stock
 * or creating a finalized SalesInvoice!
 */
export const confirmPrescriptionToPos = async (id, body, user, ip) => {
  const scan = await PrescriptionScanModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!scan) throw NotFoundException({ message: "Prescription scan not found" });
  await assertBranchAccess(user, scan.branchId, { requireActive: true });

  if (scan.status === PrescriptionScanStatusEnum.INVOICED || scan.salesInvoiceId) {
    throw ConflictException({
      message: "This prescription has already been invoiced",
    });
  }

  // Apply explicit approvals if supplied directly on confirm
  if (Array.isArray(body?.items) && body.items.length > 0) {
    const byLine = new Map(body.items.map((it) => [it.lineId, it]));
    for (const line of scan.items) {
      const incoming = byLine.get(line.lineId);
      if (incoming) {
        line.selectedMedicineId = toObjectId(incoming.selectedMedicineId);
        line.approvedQuantity = incoming.approvedQuantity;
        line.approvedSaleUnit = incoming.approvedSaleUnit ?? "pack";
        line.approvedForInvoice = true;
      } else {
        line.approvedForInvoice = false;
      }
    }
  }

  const approvedLines = scan.items.filter(
    (l) => l.approvedForInvoice && l.selectedMedicineId,
  );
  if (!approvedLines.length) {
    throw BadRequestException({
      message: "Approve at least one available medicine before transferring to POS",
    });
  }

  const settings = await getTenantSettings(user.ownerId);
  const nearExpiryThreshold =
    settings.posNearExpiryAlertDays ??
    (Array.isArray(settings.expiryAlertDays) && settings.expiryAlertDays.length
      ? Math.max(...settings.expiryAlertDays)
      : 90);

  const medIds = [...new Set(approvedLines.map((l) => String(l.selectedMedicineId)))];
  const [meds, stocks, tenantSettings] = await Promise.all([
    MedicineModel.find({
      _id: { $in: medIds },
      status: MedicineStatusEnum.ACTIVE,
      $or: [
        { scope: "global", ownerId: null },
        { scope: "tenant", ownerId: user.ownerId },
      ],
    })
      .select(
        "_id brandName brandNameAr genericName barcode concentration dosageForm unitOfMeasurement isStripBased stripsPerPack defaultSellingPriceMinor defaultStripSellingPriceMinor",
      )
      .lean(),
    PharmacyStockModel.find({
      ownerId: user.ownerId,
      branchId: scan.branchId,
      medicineId: { $in: medIds },
    }).lean(),
    TenantMedicineSettingModel.find({
      ownerId: user.ownerId,
      medicineId: { $in: medIds },
    }).lean(),
  ]);

  const medMap = new Map(meds.map((m) => [String(m._id), m]));
  const stockMap = new Map(stocks.map((s) => [String(s.medicineId), s]));
  const tsMap = new Map(tenantSettings.map((t) => [String(t.medicineId), t]));

  const posItems = [];
  for (const line of approvedLines) {
    const mKey = String(line.selectedMedicineId);
    const med = medMap.get(mKey);
    if (!med) {
      throw BadRequestException({
        message: "One or more approved medicines are no longer active in the catalog",
      });
    }

    const isStripBased = Boolean(med.isStripBased);
    const stripsPerPack = isStripBased ? Math.max(2, med.stripsPerPack ?? 2) : 1;
    const saleUnit = isStripBased && line.approvedSaleUnit === "strip" ? "strip" : "pack";
    const saleQuantity = Math.max(1, Math.trunc(Number(line.approvedQuantity) || 1));
    const requestedBaseUnits =
      isStripBased && saleUnit === "pack"
        ? saleQuantity * stripsPerPack
        : saleQuantity;

    const fefo = await previewFefoBatches({
      ownerId: user.ownerId,
      branchId: toObjectId(scan.branchId),
      medicineId: med._id,
      requestedQty: requestedBaseUnits,
      timezone: settings.timezone,
    });

    if (fefo.availableQuantity <= 0) {
      throw BadRequestException({
        message: `${med.brandName} has no sellable non-expired stock in this branch`,
      });
    }

    const st = stockMap.get(mKey);
    const ts = tsMap.get(mKey);
    const sellingPriceMinor =
      st?.sellingPriceMinor ||
      ts?.sellingPriceMinor ||
      med.defaultSellingPriceMinor ||
      0;
    const stripSellingPriceMinor = resolveEffectiveStripPriceMinor({
      packSellingPriceMinor: sellingPriceMinor,
      stripsPerPack,
      branchStripPriceMinor: st?.stripSellingPriceMinor ?? null,
      tenantStripPriceMinor: ts?.stripSellingPriceMinor ?? null,
      medStripPriceMinor: med.defaultStripSellingPriceMinor ?? null,
    });
    const nearExpiry = evaluateNearExpiry(
      fefo.eligibleBatches,
      nearExpiryThreshold,
      settings.timezone,
    );

    const posItem = {
      lineId: line.lineId,
      medicineId: med._id,
      brandName: med.brandName,
      brandNameAr: med.brandNameAr ?? null,
      genericName: med.genericName ?? null,
      barcode: med.barcode ?? null,
      concentration: med.concentration ?? null,
      dosageForm: med.dosageForm ?? null,
      unitOfMeasurement: med.unitOfMeasurement || "box",
      isStripBased,
      stripsPerPack,
      saleUnit,
      saleQuantity,
      requestedBaseUnits,
      sellingPriceMinor,
      stripSellingPriceMinor,
      availableQuantity: fefo.availableQuantity,
      expiredStockQuantity: fefo.expiredStockQuantity,
      fefoPreview: fefo.previewAllocations,
      eligibleBatches: nearExpiry.eligibleBatches,
      nearestEligibleBatch: nearExpiry.nearestEligibleBatch,
      daysUntilExpiry: nearExpiry.daysUntilExpiry,
      isNearExpiry: nearExpiry.isNearExpiry,
      nearExpiryThresholdDays: nearExpiry.nearExpiryThresholdDays,
      dosageInstructions:
        line.editedDosageInstructions ?? line.aiExtracted?.dosageInstructions ?? null,
    };

    if (isBranchScopedRole(user.role)) {
      delete posItem.defaultPurchasePriceMinor;
    }
    posItems.push(posItem);
  }

  scan.status = PrescriptionScanStatusEnum.CONFIRMED_TO_POS;
  scan.confirmedBy = user._id;
  scan.confirmedAt = new Date();
  await scan.save();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: scan.branchId,
    action: ActivityActionEnum.PRESCRIPTION_CONFIRMED,
    entityType: "prescription_scan",
    entityId: scan._id,
    newValues: {
      approvedItemsCount: posItems.length,
      editedItemsCount: approvedLines.filter((l) => l.pharmacistEdited).length,
    },
    ip,
  });

  return {
    prescriptionScanId: scan._id,
    branchId: scan.branchId,
    status: scan.status,
    posItems,
    inventoryDeducted: false,
    invoiceCreated: false,
  };
};

/**
 * 30-day retention purge job:
 * Securely deletes expired prescription image files from disk AND clears
 * sensitive identifying patient/doctor fields from `prescription_scans`,
 * while preserving anonymized operational & sales audit references.
 */
export const purgeExpiredPrescriptionImages = async (now = new Date()) => {
  const expired = await PrescriptionScanModel.find({
    imagePurgedAt: null,
    imageExpiresAt: { $lte: now },
  })
    .select("_id ownerId branchId fileId")
    .limit(200)
    .lean();

  let purged = 0;
  for (const doc of expired) {
    try {
      if (doc.fileId) {
        const file = await FileModel.findById(doc.fileId).lean();
        if (file) {
          const fullPath = resolvePrivateFilePath(file);
          if (existsSync(fullPath)) {
            await unlink(fullPath).catch(() => {});
          }
          await FileModel.deleteOne({ _id: file._id });
        }
      }

      await PrescriptionScanModel.updateOne(
        { _id: doc._id },
        {
          $set: {
            fileId: null,
            imagePurgedAt: now,
            "extractedHeader.patientName.value": null,
            "extractedHeader.doctorName.value": null,
            "extractedHeader.notes.value": null,
            "reviewedHeader.patientName": null,
            "reviewedHeader.doctorName": null,
            "reviewedHeader.notes": null,
          },
        },
      );

      await logActivity({
        ownerId: doc.ownerId,
        branchId: doc.branchId,
        action: ActivityActionEnum.PRESCRIPTION_IMAGE_PURGED,
        entityType: "prescription_scan",
        entityId: doc._id,
        newValues: { retentionDays: PRESCRIPTION_IMAGE_RETENTION_DAYS },
      });
      purged += 1;
    } catch (err) {
      console.error(
        `Failed to purge expired prescription scan ${doc._id}:`,
        err.message,
      );
    }
  }

  return { purged };
};
