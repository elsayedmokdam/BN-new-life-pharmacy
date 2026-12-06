// Multi-signal prescription medicine matcher & confidence classifier.
// Safety rule: NEVER silently substitute an uncertain, ambiguous, or mismatched medicine.
import {
  BatchStatusEnum,
  MedicineStatusEnum,
  PrescriptionItemStatusEnum,
} from "../../common/enum/index.js";
import {
  buildMultilingualRegex,
  escapeRegex,
  normalizeSearchTerm,
  toObjectId,
} from "../../common/utils/index.js";

const normalizeSearchText = (raw) =>
  normalizeSearchTerm(raw)
    .toLowerCase()
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي");
import {
  MedicineModel,
  PharmacyStockModel,
  StockBatchModel,
  TenantMedicineSettingModel,
} from "../../DB/models/index.js";
import { startOfTodayUtc } from "../accounting/fefo.service.js";
import { normalizeDosageForm } from "../medicine/dosageForm.util.js";
import { resolveEffectiveStripPriceMinor } from "../medicine/packaging.util.js";

/** Normalizes strength tokens like "1g" -> "1000mg", "500 mg" -> "500mg" for exact comparison. */
export const normalizeStrengthToken = (raw) => {
  if (!raw) return null;
  const cleaned = String(raw)
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/ميكروجرام|مكجم/g, "mcg")
    .replace(/مجم|ملجم|ملغم/g, "mg")
    .replace(/جرام|غرام|جم/g, "g")
    .replace(/ملل|مل/g, "ml");

  // Convert standalone grams (e.g., 1g -> 1000mg, 0.5g -> 500mg)
  const gMatch = cleaned.match(/^(\d+(?:\.\d+)?)g$/);
  if (gMatch) {
    const mg = Math.round(Number(gMatch[1]) * 1000);
    return `${mg}mg`;
  }
  const mgMatch = cleaned.match(/^(\d+(?:\.\d+)?)mg$/);
  if (mgMatch) {
    return `${Number(mgMatch[1])}mg`;
  }
  return cleaned || null;
};

/**
 * Pure multi-signal medicine scorer & 4-state classifier (unit-testable).
 * States:
 * - `not_found`: no reliable catalog candidate
 * - `needs_review`: low AI confidence, low match score, ambiguous top candidates,
 *                   active-ingredient-only match, or strength/dosage-form mismatch
 * - `out_of_stock`: clear catalog match, but 0 sellable non-expired branch stock
 * - `available`: clear catalog match with > 0 sellable branch stock (still requires pharmacist approval!)
 */
export const classifyPrescriptionLineMatch = ({
  aiItem,
  catalogMedicines = [],
  stockByMedId = new Map(),
  sellableQtyByMedId = new Map(),
  tenantSettingsByMedId = new Map(),
}) => {
  const nameNorm = normalizeSearchText(
    aiItem.recognizedName || aiItem.originalText || "",
  );
  const ingNorm = normalizeSearchText(aiItem.activeIngredient || "");
  const rxStrength = normalizeStrengthToken(aiItem.strength);
  const rxForm = aiItem.dosageForm
    ? (normalizeDosageForm(aiItem.dosageForm, { allowCustom: true }) || null)
    : null;

  const scored = [];

  for (const med of catalogMedicines) {
    const bn = normalizeSearchText(med.brandName || "");
    const bna = normalizeSearchText(med.brandNameAr || "");
    const gn = normalizeSearchText(med.genericName || "");
    const ing = normalizeSearchText(med.activeIngredient || "");
    const altNames = (med.alternativeNames || []).map((a) =>
      normalizeSearchText(a),
    );
    const medStrength = normalizeStrengthToken(med.concentration);
    const medForm = med.dosageForm
      ? (normalizeDosageForm(med.dosageForm, { allowCustom: true }) || null)
      : null;

    let nameScore = 0;
    const matchReasons = [];
    let brandMatched = false;

    if (nameNorm) {
      if (
        (bn && bn === nameNorm) ||
        (bna && bna === nameNorm) ||
        altNames.includes(nameNorm)
      ) {
        nameScore = 0.65;
        brandMatched = true;
        matchReasons.push("exact_brand");
      } else if (gn && gn === nameNorm) {
        nameScore = 0.56;
        brandMatched = true;
        matchReasons.push("exact_generic");
      } else if (
        (bn && (bn.includes(nameNorm) || nameNorm.includes(bn))) ||
        (bna && (bna.includes(nameNorm) || nameNorm.includes(bna))) ||
        altNames.some((a) => a && (a.includes(nameNorm) || nameNorm.includes(a)))
      ) {
        nameScore = 0.48;
        brandMatched = true;
        matchReasons.push("partial_brand");
      } else {
        const tokens = nameNorm.split(/\s+/).filter((t) => t.length >= 3);
        const hay = `${bn} ${bna} ${gn} ${altNames.join(" ")}`;
        const hitCount = tokens.filter((t) => hay.includes(t)).length;
        if (tokens.length > 0 && hitCount > 0) {
          nameScore = Number(((hitCount / tokens.length) * 0.42).toFixed(2));
          if (hitCount / tokens.length >= 0.5) brandMatched = true;
          matchReasons.push("token_match");
        }
      }
    }

    let ingredientScore = 0;
    if (
      ingNorm &&
      ing &&
      (ing.includes(ingNorm) || ingNorm.includes(ing))
    ) {
      ingredientScore = brandMatched ? 0.15 : 0.36;
      matchReasons.push("active_ingredient");
    }

    const baseRelevance = nameScore + ingredientScore;
    if (baseRelevance < 0.35) continue;

    let score = baseRelevance;
    const mismatchWarnings = [];

    // Strength check
    if (rxStrength && medStrength) {
      if (rxStrength === medStrength) {
        score += 0.12;
        matchReasons.push("strength_match");
      } else if (
        !medStrength.includes(rxStrength) &&
        !rxStrength.includes(medStrength)
      ) {
        score -= 0.25;
        mismatchWarnings.push("strength_mismatch");
      }
    } else if (!rxStrength && nameNorm && medStrength) {
      // Strength embedded in brand/original text check
      const compactName = normalizeStrengthToken(
        (aiItem.originalText || "").match(/\d+(?:\.\d+)?\s*(?:mg|g|ml|mcg|جم|مجم)/i)?.[0],
      );
      if (compactName) {
        if (compactName === medStrength) {
          score += 0.12;
          matchReasons.push("strength_match");
        } else {
          score -= 0.25;
          mismatchWarnings.push("strength_mismatch");
        }
      }
    }

    // Dosage form check
    if (rxForm && medForm) {
      if (rxForm === medForm) {
        score += 0.08;
        matchReasons.push("dosage_form_match");
      } else {
        score -= 0.2;
        mismatchWarnings.push("dosage_form_mismatch");
      }
    }

    const clampedScore = Number(Math.min(0.99, Math.max(0.1, score)).toFixed(2));
    const medKey = String(med._id);
    const st = stockByMedId.get(medKey);
    const ts = tenantSettingsByMedId.get(medKey);
    const availQty = sellableQtyByMedId.get(medKey) ?? 0;

    const isStripBased = Boolean(med.isStripBased);
    const stripsPerPack = isStripBased ? Math.max(2, med.stripsPerPack ?? 2) : 1;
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

    scored.push({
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
      availableQuantity: availQty,
      score: clampedScore,
      matchReasons,
      mismatchWarnings,
      _brandMatched: brandMatched,
    });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      (b.availableQuantity > 0 ? 1 : 0) - (a.availableQuantity > 0 ? 1 : 0),
  );
  const topCandidates = scored.slice(0, 5);

  if (!topCandidates.length) {
    return {
      matchStatus: PrescriptionItemStatusEnum.NOT_FOUND,
      matchConfidence: 0,
      selectedMedicineId: null,
      mismatchWarnings: [],
      candidates: [],
    };
  }

  const top = topCandidates[0];
  const second = topCandidates[1];
  const aiConf = Number(aiItem.confidence) || 0;
  const combinedConf = Number(
    Math.min(0.99, top.score * (0.4 + 0.6 * aiConf)).toFixed(2),
  );

  const isAmbiguous = Boolean(second && top.score - second.score < 0.12);
  const hasCriticalMismatch = top.mismatchWarnings.length > 0;
  const isUncertain =
    aiConf < 0.75 ||
    combinedConf < 0.62 ||
    top.score < 0.62 ||
    !top._brandMatched ||
    isAmbiguous ||
    hasCriticalMismatch;

  const cleanCandidates = topCandidates.map(({ _brandMatched: _, ...c }) => c);

  if (isUncertain) {
    return {
      matchStatus: PrescriptionItemStatusEnum.NEEDS_REVIEW,
      matchConfidence: combinedConf,
      selectedMedicineId: null, // Never silently pre-select uncertain match!
      mismatchWarnings: [
        ...top.mismatchWarnings,
        ...(isAmbiguous ? ["multiple_candidates"] : []),
        ...(aiConf < 0.75 ? ["low_ai_confidence"] : []),
      ],
      candidates: cleanCandidates,
    };
  }

  if (top.availableQuantity <= 0) {
    return {
      matchStatus: PrescriptionItemStatusEnum.OUT_OF_STOCK,
      matchConfidence: combinedConf,
      selectedMedicineId: top.medicineId,
      mismatchWarnings: top.mismatchWarnings,
      candidates: cleanCandidates,
    };
  }

  return {
    matchStatus: PrescriptionItemStatusEnum.AVAILABLE,
    matchConfidence: combinedConf,
    selectedMedicineId: top.medicineId,
    mismatchWarnings: top.mismatchWarnings,
    candidates: cleanCandidates,
  };
};

/**
 * Batched DB matcher for all extracted prescription lines (zero N+1 queries).
 */
export const matchPrescriptionItemsToInventory = async ({
  ownerId,
  branchId,
  extractedItems = [],
  timezone,
}) => {
  const oid = toObjectId(ownerId);
  const bid = toObjectId(branchId);

  // Collect all unique search tokens across extracted items
  const termSet = new Set();
  for (const it of extractedItems) {
    for (const raw of [it.recognizedName, it.originalText, it.activeIngredient]) {
      if (!raw) continue;
      const trimmed = String(raw).trim();
      if (trimmed.length >= 2) termSet.add(trimmed);
      for (const tok of trimmed.split(/\s+/)) {
        if (tok.length >= 3 && !/^\d+(?:mg|g|ml)?$/i.test(tok)) {
          termSet.add(tok);
        }
      }
    }
  }

  const terms = [...termSet].slice(0, 30);
  let catalogMedicines = [];
  if (terms.length) {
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
    catalogMedicines = await MedicineModel.find({
      $and: [
        {
          status: MedicineStatusEnum.ACTIVE,
          $or: [
            { scope: "global", ownerId: null },
            { scope: "tenant", ownerId: oid },
          ],
        },
        { $or: orClauses },
      ],
    })
      .select(
        "_id brandName brandNameAr genericName alternativeNames activeIngredient concentration dosageForm barcode isStripBased stripsPerPack defaultSellingPriceMinor defaultStripSellingPriceMinor",
      )
      .limit(80)
      .lean();
  }

  const medIds = catalogMedicines.map((m) => m._id);
  const todayStart = startOfTodayUtc(timezone);

  const [stocks, sellableAgg, tenantSettings] = medIds.length
    ? await Promise.all([
        PharmacyStockModel.find({
          ownerId: oid,
          branchId: bid,
          medicineId: { $in: medIds },
        })
          .select("medicineId sellingPriceMinor stripSellingPriceMinor availableQuantity")
          .lean(),
        StockBatchModel.aggregate([
          {
            $match: {
              ownerId: oid,
              branchId: bid,
              medicineId: { $in: medIds },
              status: BatchStatusEnum.ACTIVE,
              remainingQuantity: { $gt: 0 },
              expiryDate: { $gt: todayStart },
            },
          },
          {
            $group: {
              _id: "$medicineId",
              sellableQty: { $sum: "$remainingQuantity" },
            },
          },
        ]),
        TenantMedicineSettingModel.find({
          ownerId: oid,
          medicineId: { $in: medIds },
        })
          .select("medicineId sellingPriceMinor stripSellingPriceMinor")
          .lean(),
      ])
    : [[], [], []];

  const stockByMedId = new Map(stocks.map((s) => [String(s.medicineId), s]));
  const sellableQtyByMedId = new Map(
    sellableAgg.map((r) => [String(r._id), r.sellableQty]),
  );
  const tenantSettingsByMedId = new Map(
    tenantSettings.map((t) => [String(t.medicineId), t]),
  );

  return extractedItems.map((aiItem) => {
    const match = classifyPrescriptionLineMatch({
      aiItem,
      catalogMedicines,
      stockByMedId,
      sellableQtyByMedId,
      tenantSettingsByMedId,
    });
    return {
      lineId: aiItem.lineId,
      aiExtracted: {
        originalText: aiItem.originalText,
        recognizedName: aiItem.recognizedName,
        activeIngredient: aiItem.activeIngredient,
        strength: aiItem.strength,
        dosageForm: aiItem.dosageForm,
        quantity: aiItem.quantity,
        dosageInstructions: aiItem.dosageInstructions,
        frequency: aiItem.frequency,
        duration: aiItem.duration,
        additionalInstructions: aiItem.additionalInstructions,
        missingFields: aiItem.missingFields,
        confidence: aiItem.confidence,
      },
      pharmacistEdited: false,
      editedFields: [],
      selectedMedicineId: match.selectedMedicineId,
      approvedQuantity: aiItem.quantity ?? 1,
      approvedSaleUnit: "pack",
      approvedForInvoice: false, // Pharmacist MUST explicitly review & approve!
      matchStatus: match.matchStatus,
      matchConfidence: match.matchConfidence,
      mismatchWarnings: match.mismatchWarnings,
      candidates: match.candidates,
    };
  });
};
