/**
 * POS AI Medicine Package Image Identification Service.
 *
 * Strictly separate from Supplier Purchase Invoice OCR:
 * - Purpose: help a cashier identify a medicine box/strip presented by a customer.
 * - Uses the existing Gemini Vision client & retry infrastructure (`runGeminiStructuredVision`).
 * - Returns ranked local catalog candidates with current branch availability & selling price.
 * - Requires explicit cashier confirmation; NEVER auto-adds to cart or mutates stock.
 */
import { Type } from "@google/genai";
import {
  MedicineStatusEnum,
  RoleEnum,
  isBranchScopedRole,
} from "../../common/enum/index.js";
import { BadRequestException } from "../../common/exceptions/index.js";
import { escapeRegex, toObjectId } from "../../common/utils/index.js";
import { NODE_ENV } from "../../config.js";
import {
  MedicineBarcodeModel,
  MedicineModel,
  PharmacyStockModel,
  TenantMedicineSettingModel,
} from "../../DB/models/index.js";
import { assertBranchAccess } from "../../middleware/authorization.middleware.js";
import {
  evaluateNearExpiry,
  previewFefoBatches,
} from "../accounting/fefo.service.js";
import { parseScannedBarcode } from "../medicine/barcode.parser.js";
import {
  isGeminiVisionConfigured,
  runGeminiStructuredVision,
} from "../ocr/ocr.provider.js";
import { getTenantSettings } from "../settings/settings.service.js";

const PACKAGE_PROMPT = `
You are a clinical pharmacy packaging vision assistant supporting Arabic and English medicine boxes, strips, and bottles.

Inspect the uploaded medicine package image and extract ONLY what is clearly visible into strict JSON:
{
  "arabicName": "string|null",
  "englishName": "string|null",
  "activeIngredient": "string|null",
  "strength": "string|null",
  "dosageForm": "string|null",
  "manufacturer": "string|null",
  "barcode": "string|null",
  "confidence": 0.0,
  "warnings": []
}

RULES:
1. Extract Arabic and English trade names separately if visible.
2. Do NOT invent or guess missing medicine details — return null for unreadable fields.
3. Extract strength/concentration (e.g., "500mg", "1g", "125mg/5ml") and dosage form (e.g., "Tablets", "Syrup", "Capsules") if visible.
4. Confidence must be between 0 and 1.
5. If image is blurry, cropped, or not a medicine package, set confidence <= 0.3 and add a clear warning.
6. Return JSON only.
`;

const nullableString = { type: Type.STRING, nullable: true };

const PACKAGE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    arabicName: nullableString,
    englishName: nullableString,
    activeIngredient: nullableString,
    strength: nullableString,
    dosageForm: nullableString,
    manufacturer: nullableString,
    barcode: nullableString,
    confidence: { type: Type.NUMBER },
    warnings: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: ["confidence", "warnings"],
};

const extractPackageDetails = async ({ buffer, mimeType, originalName }) => {
  if (!isGeminiVisionConfigured()) {
    if (NODE_ENV === "production") {
      throw BadRequestException({
        message: "AI image identification provider is not configured",
      });
    }
    const baseName = String(originalName ?? "")
      .replace(/\.[^.]+$/, "")
      .replace(/[_-]+/g, " ")
      .trim();
    return {
      provider: NODE_ENV === "test" ? "test-vision" : "fallback-vision",
      extracted: {
        arabicName: null,
        englishName: baseName || null,
        activeIngredient: null,
        strength: null,
        dosageForm: null,
        manufacturer: null,
        barcode: null,
        confidence: baseName ? 0.65 : 0.2,
        warnings: [
          "GEMINI_API_KEY is not configured; filename fallback used for non-production review.",
        ],
      },
    };
  }

  const { provider, parsed } = await runGeminiStructuredVision({
    buffer,
    mimeType,
    prompt: PACKAGE_PROMPT,
    responseSchema: PACKAGE_SCHEMA,
    tag: "Gemini POS Vision",
  });

  const conf = Number(parsed?.confidence);
  return {
    provider,
    extracted: {
      arabicName: parsed?.arabicName ? String(parsed.arabicName).trim() : null,
      englishName: parsed?.englishName ? String(parsed.englishName).trim() : null,
      activeIngredient: parsed?.activeIngredient
        ? String(parsed.activeIngredient).trim()
        : null,
      strength: parsed?.strength ? String(parsed.strength).trim() : null,
      dosageForm: parsed?.dosageForm ? String(parsed.dosageForm).trim() : null,
      manufacturer: parsed?.manufacturer
        ? String(parsed.manufacturer).trim()
        : null,
      barcode: parsed?.barcode ? String(parsed.barcode).trim() : null,
      confidence: Number.isFinite(conf) ? Math.min(1, Math.max(0, conf)) : 0.5,
      warnings: Array.isArray(parsed?.warnings)
        ? parsed.warnings.map(String)
        : [],
    },
  };
};

export const identifyMedicineFromPosImage = async (
  { branchId, file },
  user,
) => {
  await assertBranchAccess(user, branchId, { requireActive: true });
  if (!file?.buffer) {
    throw BadRequestException({ message: "Medicine image file is required" });
  }

  const { provider, extracted } = await extractPackageDetails(file);
  const catalogScope = {
    status: MedicineStatusEnum.ACTIVE,
    $or: [
      { scope: "global", ownerId: null },
      { scope: "tenant", ownerId: user.ownerId },
    ],
  };

  const orClauses = [];
  let barcodeCandidates = [];

  if (extracted.barcode) {
    const parsedBc = parseScannedBarcode(extracted.barcode);
    barcodeCandidates = parsedBc.lookupCandidates;
    if (barcodeCandidates.length) {
      const alt = await MedicineBarcodeModel.find({
        barcode: { $in: barcodeCandidates },
        isActive: { $ne: false },
        $or: [{ ownerId: null }, { ownerId: user.ownerId }],
      })
        .select("medicineId")
        .lean();
      orClauses.push({ barcode: { $in: barcodeCandidates } });
      if (alt.length) {
        orClauses.push({ _id: { $in: alt.map((a) => a.medicineId) } });
      }
    }
  }

  const textQueries = [
    extracted.englishName,
    extracted.arabicName,
    extracted.activeIngredient,
  ]
    .filter(Boolean)
    .flatMap((str) => {
      const full = str.trim();
      const firstToken = full.split(/\s+/)[0];
      return firstToken && firstToken.length >= 2 && firstToken !== full
        ? [full, firstToken]
        : full.length >= 2
          ? [full]
          : [];
    });

  for (const term of [...new Set(textQueries)]) {
    const rx = new RegExp(escapeRegex(term), "i");
    orClauses.push(
      { brandName: rx },
      { brandNameAr: rx },
      { genericName: rx },
      { alternativeNames: rx },
      { activeIngredient: rx },
    );
  }

  let matchedDocs = [];
  if (orClauses.length) {
    matchedDocs = await MedicineModel.find({
      $and: [catalogScope, { $or: orClauses }],
    })
      .limit(20)
      .lean();
  }

  const enLower = (extracted.englishName ?? "").toLowerCase();
  const arLower = (extracted.arabicName ?? "").toLowerCase();
  const ingLower = (extracted.activeIngredient ?? "").toLowerCase();
  const strLower = (extracted.strength ?? "").toLowerCase();
  const formLower = (extracted.dosageForm ?? "").toLowerCase();

  const ranked = matchedDocs
    .map((m) => {
      let score = 0.25;
      const bn = (m.brandName ?? "").toLowerCase();
      const bna = (m.brandNameAr ?? "").toLowerCase();
      const gn = (m.genericName ?? "").toLowerCase();
      const ing = (m.activeIngredient ?? "").toLowerCase();
      const conc = (m.concentration ?? "").toLowerCase();
      const df = (m.dosageForm ?? "").toLowerCase();

      if (barcodeCandidates.length && m.barcode && barcodeCandidates.includes(m.barcode)) {
        score = 0.98;
      } else {
        if (enLower && (bn === enLower || gn === enLower)) score = Math.max(score, 0.9);
        else if (enLower && (bn.includes(enLower) || enLower.includes(bn)))
          score = Math.max(score, 0.72);

        if (arLower && bna && bna === arLower) score = Math.max(score, 0.92);
        else if (arLower && bna && (bna.includes(arLower) || arLower.includes(bna)))
          score = Math.max(score, 0.75);

        if (ingLower && ing && (ing.includes(ingLower) || ingLower.includes(ing))) {
          score = Math.min(0.95, score + 0.12);
        }
        if (strLower && conc && (conc.includes(strLower) || strLower.includes(conc))) {
          score = Math.min(0.97, score + 0.1);
        }
        if (formLower && df && (df.includes(formLower) || formLower.includes(df))) {
          score = Math.min(0.98, score + 0.06);
        }
      }

      const finalConfidence = Number(
        Math.min(0.99, score * (0.5 + 0.5 * extracted.confidence)).toFixed(2),
      );
      return { med: m, confidence: finalConfidence };
    })
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 6);

  const medIds = ranked.map((r) => r.med._id);
  const [settings, stocks, tenantSettings] = await Promise.all([
    getTenantSettings(user.ownerId),
    medIds.length
      ? PharmacyStockModel.find({
          ownerId: user.ownerId,
          branchId,
          medicineId: { $in: medIds },
        }).lean()
      : [],
    medIds.length
      ? TenantMedicineSettingModel.find({
          ownerId: user.ownerId,
          medicineId: { $in: medIds },
        }).lean()
      : [],
  ]);

  const stockMap = new Map(stocks.map((s) => [String(s.medicineId), s]));
  const tsMap = new Map(tenantSettings.map((t) => [String(t.medicineId), t]));

  const candidates = await Promise.all(
    ranked.map(async ({ med, confidence }) => {
      const st = stockMap.get(String(med._id));
      const ts = tsMap.get(String(med._id));
      const fefo = await previewFefoBatches({
        ownerId: user.ownerId,
        branchId: toObjectId(branchId),
        medicineId: med._id,
        requestedQty: 1,
        timezone: settings.timezone,
      });
      const sellingPriceMinor =
        st?.sellingPriceMinor ||
        ts?.sellingPriceMinor ||
        med.defaultSellingPriceMinor ||
        0;

      const nearExpiryThreshold =
        settings.posNearExpiryAlertDays ??
        (Array.isArray(settings.expiryAlertDays) && settings.expiryAlertDays.length
          ? Math.max(...settings.expiryAlertDays)
          : 90);
      const nearExpiry = evaluateNearExpiry(
        fefo.eligibleBatches,
        nearExpiryThreshold,
        settings.timezone,
      );

      const row = {
        medicineId: med._id,
        brandName: med.brandName,
        brandNameAr: med.brandNameAr,
        genericName: med.genericName,
        activeIngredient: med.activeIngredient,
        concentration: med.concentration,
        dosageForm: med.dosageForm,
        manufacturer: med.manufacturer,
        barcode: med.barcode,
        unitOfMeasurement: med.unitOfMeasurement || "box",
        confidence,
        sellingPriceMinor,
        availableQuantity: fefo.availableQuantity,
        expiredStockQuantity: fefo.expiredStockQuantity,
        stockStatus:
          fefo.availableQuantity > 0
            ? st?.stockStatus ?? "in_stock"
            : "out_of_stock",
        fefoPreview: fefo.previewAllocations,
        eligibleBatches: nearExpiry.eligibleBatches,
        nearestEligibleBatch: nearExpiry.nearestEligibleBatch,
        daysUntilExpiry: nearExpiry.daysUntilExpiry,
        isNearExpiry: nearExpiry.isNearExpiry,
        nearExpiryThresholdDays: nearExpiry.nearExpiryThresholdDays,
      };
      if (isBranchScopedRole(user.role)) {
        // Guarantee BR-06: never expose purchase cost to staff
        delete row.defaultPurchasePriceMinor;
      }
      return row;
    }),
  );

  return {
    provider,
    extracted,
    candidates,
    requiresConfirmation: true,
    warnings: extracted.warnings,
  };
};
