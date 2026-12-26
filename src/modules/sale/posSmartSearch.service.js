import {
  BatchStatusEnum,
  BranchStatusEnum,
  MedicineStatusEnum,
  RoleEnum,
} from "../../common/enum/index.js";
import {
  buildMultiFieldTextClause,
  buildMultilingualRegex,
  escapeRegex,
  normalizeSearchTerm,
  toObjectId,
} from "../../common/utils/index.js";
import {
  MedicineCatalogModel,
  MedicineModel,
  PharmacyModel,
  PharmacyStockModel,
  StockBatchModel,
} from "../../DB/models/index.js";
import { assertBranchAccess } from "../../middleware/authorization.middleware.js";
import {
  normalizeCatalogReadRecord,
  normalizeReferenceText,
} from "../catalog/catalog.parser.js";
import {
  evaluateNearExpiry,
  startOfTodayUtc,
} from "../accounting/fefo.service.js";
import {
  buildBarcodeMatchClause,
  buildBarcodePrefixCandidates,
} from "../medicine/barcodeSearch.service.js";
import { lookupMedicines } from "../medicine/medicine.service.js";
import { decomposeStockUnits } from "../medicine/packaging.util.js";
import { getTenantSettings } from "../settings/settings.service.js";

// Bounded in-memory TTL cache strictly for public read-only Egyptian Reference Catalog queries.
// NEVER stores tenant-specific inventory or stock data.
const CATALOG_CACHE_TTL_MS = 5 * 60 * 1000;
const CATALOG_CACHE_MAX = 250;
const catalogQueryCache = new Map();

const getCachedCatalogMatches = (cacheKey) => {
  const entry = catalogQueryCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    catalogQueryCache.delete(cacheKey);
    return null;
  }
  return entry.value;
};

const setCachedCatalogMatches = (cacheKey, value) => {
  if (catalogQueryCache.size >= CATALOG_CACHE_MAX) {
    const oldestKey = catalogQueryCache.keys().next().value;
    if (oldestKey !== undefined) catalogQueryCache.delete(oldestKey);
  }
  catalogQueryCache.set(cacheKey, {
    value,
    expiresAt: Date.now() + CATALOG_CACHE_TTL_MS,
  });
};

export const normalizeClinicalToken = (raw) =>
  normalizeSearchTerm(String(raw ?? ""), 160)
    .toLowerCase()
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/\s+/g, " ")
    .trim();

export const normalizeStrengthToken = (raw) =>
  normalizeClinicalToken(raw)
    .replace(/\s+/g, "")
    .replace(/milligram(s)?/g, "mg")
    .replace(/microgram(s)?/g, "mcg")
    .replace(/gram(s)?/g, "g")
    .replace(/milliliter(s)?/g, "ml");

export const normalizeDosageFormToken = (raw) =>
  normalizeClinicalToken(raw)
    .replace(/tablets?|tabs?/g, "tablet")
    .replace(/capsules?|caps?/g, "capsule")
    .replace(/syrups?/g, "syrup")
    .replace(/injections?|ampoules?|vials?/g, "injection")
    .replace(/creams?/g, "cream")
    .replace(/ointments?/g, "ointment")
    .replace(/suspensions?/g, "suspension")
    .replace(/suppositor(y|ies)/g, "suppository")
    .replace(/drops?/g, "drops")
    .replace(/sprays?/g, "spray")
    .replace(/sachets?/g, "sachet")
    .replace(/gels?/g, "gel");

/**
 * Splits a single or combination active ingredient field (e.g. "Paracetamol + Caffeine",
 * "Amoxicillin / Clavulanic Acid") into canonical normalized ingredient tokens.
 */
export const parseActiveIngredients = (raw) => {
  const clean = normalizeClinicalToken(raw);
  if (!clean) return [];
  return [
    ...new Set(
      clean
        .split(/(?:\s*(?:\+|\/|,|&)\s*|\s+(?:and|with|و)\s+)/i)
        .map((part) => part.replace(/\b\d+(\.\d+)?\s*(mg|mcg|g|ml|iu|%)\b/gi, "").trim())
        .filter((part) => part.length >= 2),
    ),
  ].sort();
};

/**
 * Computes clinical similarity between a reference medicine and a pharmacy inventory candidate.
 * Requires overlapping active ingredients (never relies solely on brand-name string similarity).
 * Explicitly reports strength and dosage-form equality so pharmacists can review safely.
 */
export const scoreClinicalSimilarity = (reference, candidate) => {
  const refIngs = parseActiveIngredients(reference?.activeIngredient);
  const candIngs = parseActiveIngredients(
    candidate?.activeIngredient || candidate?.genericName,
  );
  if (!refIngs.length || !candIngs.length) {
    return {
      isSimilar: false,
      score: 0,
      sameActiveIngredient: false,
      sameStrength: false,
      sameDosageForm: false,
      matchedIngredients: [],
    };
  }

  const candSet = new Set(candIngs);
  const matchedIngredients = refIngs.filter(
    (ing) =>
      candSet.has(ing) ||
      candIngs.some((c) => c.includes(ing) || ing.includes(c)),
  );
  if (!matchedIngredients.length) {
    return {
      isSimilar: false,
      score: 0,
      sameActiveIngredient: false,
      sameStrength: false,
      sameDosageForm: false,
      matchedIngredients: [],
    };
  }

  const exactIngredientSet =
    matchedIngredients.length === refIngs.length &&
    refIngs.length === candIngs.length;

  const refStrength = normalizeStrengthToken(
    reference?.strength || reference?.concentration,
  );
  const candStrength = normalizeStrengthToken(
    candidate?.concentration || candidate?.strength,
  );
  const sameStrength =
    Boolean(refStrength && candStrength) && refStrength === candStrength;

  const refForm = normalizeDosageFormToken(reference?.dosageForm);
  const candForm = normalizeDosageFormToken(candidate?.dosageForm);
  const sameDosageForm = Boolean(refForm && candForm) && refForm === candForm;

  let score = exactIngredientSet
    ? 60
    : Math.round((matchedIngredients.length / Math.max(refIngs.length, candIngs.length)) * 45);
  if (sameStrength) score += 25;
  if (sameDosageForm) score += 15;

  return {
    isSimilar: true,
    score,
    sameActiveIngredient: exactIngredientSet,
    sameStrength,
    sameDosageForm,
    matchedIngredients,
  };
};

export const clearReferenceCatalogSearchCache = () => {
  catalogQueryCache.clear();
};

const CATALOG_SEARCH_SELECT =
  "nameEn nameAr scientificName activeIngredient strength dosageForm manufacturer referencePriceMinor barcode normalizedBarcode rawBarcode barcodes isStripBased stripsPerPack packagingType category name arabic active company price units description";

const CATALOG_NAME_FIELDS = [
  "nameEn",
  "nameAr",
  "normalizedName",
  "name",
  "arabic",
];

const CATALOG_GENERAL_FIELDS = [
  ...CATALOG_NAME_FIELDS,
  "activeIngredient",
  "scientificName",
  "strength",
  "dosageForm",
  "manufacturer",
  "active",
  "company",
];

const ARABIC_CHAR_RE = /[\u0600-\u06FF]/;

const ARABIC_MOJIBAKE_VARIANTS = new Map([
  ["ا", ["ا", "أ", "إ", "آ", "ٱ"]],
  ["أ", ["ا", "أ", "إ", "آ", "ٱ"]],
  ["إ", ["ا", "أ", "إ", "آ", "ٱ"]],
  ["آ", ["ا", "أ", "إ", "آ", "ٱ"]],
  ["ٱ", ["ا", "أ", "إ", "آ", "ٱ"]],
  ["ة", ["ة", "ه"]],
  ["ه", ["ة", "ه"]],
  ["ى", ["ى", "ي"]],
  ["ي", ["ى", "ي"]],
  ["ؤ", ["ؤ", "و"]],
  ["و", ["ؤ", "و"]],
  ["ئ", ["ئ", "ى", "ي"]],
]);

const toLatin1Mojibake = (str) => Buffer.from(str, "utf8").toString("latin1");

const buildMojibakeRegex = (token) => {
  let pattern = "";
  for (const ch of token) {
    const variants = ARABIC_MOJIBAKE_VARIANTS.get(ch);
    if (variants) {
      pattern += `(?:${variants.map((v) => escapeRegex(toLatin1Mojibake(v))).join("|")})`;
    } else {
      pattern += escapeRegex(toLatin1Mojibake(ch));
    }
  }
  return new RegExp(pattern, "i");
};

/**
 * Builds a fallback regex clause matching legacy UTF-8-as-Latin-1 mojibake Arabic
 * records in `medicine_catalog` (e.g. raw mongoimport datasets) with full Arabic
 * character normalization (أ/إ/آ/ا, ة/ه, ى/ي, ؤ/و, ئ/ى/ي).
 */
const buildArabicMojibakeClause = (rawQuery) => {
  if (!ARABIC_CHAR_RE.test(rawQuery)) return null;
  const tokens = normalizeSearchTerm(rawQuery, 120)
    .split(" ")
    .filter((tok) => tok && ARABIC_CHAR_RE.test(tok))
    .slice(0, 5);
  if (!tokens.length) return null;

  const tokenClauses = tokens.map((tok) => {
    const rx = buildMojibakeRegex(tok);
    return { $or: [{ nameAr: rx }, { arabic: rx }] };
  });

  return tokenClauses.length === 1 ? tokenClauses[0] : { $and: tokenClauses };
};

const scoreReferenceCatalogMatch = (row, cleanQ, barcodeInfo) => {
  const allBarcodes = [
    row.barcode,
    row.normalizedBarcode,
    ...(Array.isArray(row.barcodes) ? row.barcodes : []),
  ]
    .filter(Boolean)
    .map((b) => String(b).toLowerCase());

  if (barcodeInfo && allBarcodes.length) {
    const exactSet = new Set(
      (barcodeInfo.exactCandidates ?? []).map((c) => String(c).toLowerCase()),
    );
    if (allBarcodes.some((b) => exactSet.has(b))) return 100;
    if (
      (barcodeInfo.prefixRegexes ?? []).some((rx) =>
        allBarcodes.some((b) => rx.test(b)),
      )
    ) {
      return 90;
    }
  }

  const normQuery = normalizeClinicalToken(cleanQ);
  const normEn = normalizeClinicalToken(row.nameEn);
  const normAr = normalizeClinicalToken(row.nameAr);

  if (normQuery) {
    if (normEn === normQuery || normAr === normQuery) return 85;
    if (
      (normEn && normEn.startsWith(normQuery)) ||
      (normAr && normAr.startsWith(normQuery))
    ) {
      return 75;
    }
    const tokens = normQuery.split(" ").filter(Boolean);
    if (
      tokens.length > 0 &&
      (tokens.every((t) => normEn.includes(t)) ||
        tokens.every((t) => normAr.includes(t)))
    ) {
      return 60;
    }
  }

  return 40;
};

const queryReferenceCatalog = async (q, limit = 12) => {
  const cleanQ = String(q ?? "").trim();
  if (!cleanQ) return [];

  const fetchCap = Math.min(60, Math.max(limit * 3, 36));
  const normalizedKey = `${normalizeClinicalToken(cleanQ)}::${cleanQ.toLowerCase()}::${fetchCap}`;
  const cached = getCachedCatalogMatches(normalizedKey);
  if (cached) return cached;

  const hasDigits = /\d/.test(cleanQ);
  const barcodeInfo = hasDigits ? buildBarcodePrefixCandidates(cleanQ) : null;
  const bcClauses = hasDigits
    ? [
        buildBarcodeMatchClause("barcode", cleanQ),
        buildBarcodeMatchClause("normalizedBarcode", cleanQ),
        buildBarcodeMatchClause("barcodes", cleanQ),
      ].filter(Boolean)
    : [];

  const normRef = normalizeReferenceText(cleanQ);
  const nameTextClause = buildMultiFieldTextClause(cleanQ, CATALOG_NAME_FIELDS);
  const mojibakeClause = buildArabicMojibakeClause(cleanQ);

  const nameOr = [];
  if (normRef) {
    nameOr.push({ normalizedName: new RegExp(`^${escapeRegex(normRef)}`, "i") });
    nameOr.push({ normalizedName: new RegExp(escapeRegex(normRef), "i") });
  }
  if (nameTextClause) nameOr.push(nameTextClause);
  if (mojibakeClause) nameOr.push(mojibakeClause);
  const nameFilter =
    nameOr.length === 1 ? nameOr[0] : nameOr.length > 1 ? { $or: nameOr } : null;

  const generalTextFilter = buildMultiFieldTextClause(
    cleanQ,
    CATALOG_GENERAL_FIELDS,
  );

  if (!bcClauses.length && !nameFilter && !generalTextFilter) return [];

  // Use `strictQuery: false` strictly on these read-only reference catalog queries so
  // legacy raw `eg_drugs.json` production fields (`name`, `arabic`, `active`, `company`)
  // are NOT stripped by Mongoose before reaching MongoDB.
  const [barcodeRawRows, nameRawRows, generalRawRows] = await Promise.all([
    bcClauses.length
      ? MedicineCatalogModel.find(
          bcClauses.length === 1 ? bcClauses[0] : { $or: bcClauses },
        )
          .setOptions({ strictQuery: false })
          .select(CATALOG_SEARCH_SELECT)
          .limit(fetchCap)
          .lean()
      : [],
    nameFilter
      ? MedicineCatalogModel.find(nameFilter)
          .setOptions({ strictQuery: false })
          .select(CATALOG_SEARCH_SELECT)
          .limit(fetchCap)
          .lean()
      : [],
    generalTextFilter
      ? MedicineCatalogModel.find(generalTextFilter)
          .setOptions({ strictQuery: false })
          .select(CATALOG_SEARCH_SELECT)
          .limit(fetchCap)
          .lean()
      : [],
  ]);

  const seenIds = new Set();
  const normalizedRows = [];
  for (const raw of [...barcodeRawRows, ...nameRawRows, ...generalRawRows]) {
    const id = String(raw._id);
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    normalizedRows.push(normalizeCatalogReadRecord(raw));
  }

  normalizedRows.sort((a, b) => {
    const scoreDiff =
      scoreReferenceCatalogMatch(b, cleanQ, barcodeInfo) -
      scoreReferenceCatalogMatch(a, cleanQ, barcodeInfo);
    if (scoreDiff !== 0) return scoreDiff;
    const lenDiff =
      String(a.nameEn || a.nameAr || "").length -
      String(b.nameEn || b.nameAr || "").length;
    if (lenDiff !== 0) return lenDiff;
    return String(a.nameEn || "").localeCompare(String(b.nameEn || ""));
  });

  const rows = normalizedRows.slice(0, fetchCap);
  setCachedCatalogMatches(normalizedKey, rows);
  return rows;
};

/**
 * 3-Step Smart POS Medicine Search using the Egyptian Reference Medicine Catalog:
 * 1. Search current branch inventory (exact/direct matches via existing `lookupMedicines`)
 * 2. Search Egyptian Reference Medicine Catalog (`MedicineCatalogModel`) when branch results are scarce or `includeSimilar=true`
 * 3. Match reference active ingredients/clinical attributes against current branch inventory,
 *    other authorized branches of the same tenant, and clearly separate reference-only items (sellable: false).
 */
export const smartPosMedicineSearch = async (query, user) => {
  const q = String(query.q ?? "").trim();
  const branchId = query.branchId;
  const limit = Math.min(Math.max(Number(query.limit) || 12, 1), 25);
  const includeSimilar =
    query.includeSimilar === true || query.includeSimilar === "true";

  if (!q || q.length < 2) {
    return {
      query: q,
      exactInBranch: [],
      outOfStockInBranch: [],
      similarInBranch: [],
      availableInOtherBranches: [],
      referenceOnly: [],
      catalogSearched: false,
    };
  }

  await assertBranchAccess(user, branchId, { requireActive: true });

  // Step 1: Fast direct search against current branch inventory using existing lookupMedicines
  // Fetch wider cap so multi-branch out-of-stock medicines never crowd out current-branch stock.
  const directMatches = await lookupMedicines(
    { q, branchId, limit: Math.min(30, Math.max(limit * 2, 24)) },
    user,
  );

  const exactInBranch = [];
  const outOfStockInBranch = [];
  const directMedIds = new Set();
  const directCatalogRefIds = new Set();

  for (const med of directMatches) {
    directMedIds.add(String(med._id));
    if (med.catalogRefId) directCatalogRefIds.add(String(med.catalogRefId));
    const entry = {
      ...med,
      matchType: "exact",
      sellable: (med.availableQuantity ?? 0) > 0,
    };
    if ((med.availableQuantity ?? 0) > 0) {
      exactInBranch.push(entry);
    } else {
      outOfStockInBranch.push(entry);
    }
  }

  // Step 2: Always search shared Egyptian Reference Medicine Catalog (read-only lookup)
  // so reference-catalog medicines appear even when absent from pharmacy catalog/stock
  // or when the branch already has 3+ in-stock matches.
  const catalogRows = await queryReferenceCatalog(q, Math.max(limit, 12));

  const shouldSearchSimilar = includeSimilar || exactInBranch.length < 3;

  // Collect reference anchors (top catalog rows + any matched direct medicine with activeIngredient)
  const anchors = shouldSearchSimilar
    ? [
        ...catalogRows.slice(0, 6),
        ...directMatches.filter((m) => m.activeIngredient).slice(0, 3),
      ]
    : [];

  const ingredientTerms = shouldSearchSimilar
    ? [
        ...new Set(
          anchors.flatMap((a) => parseActiveIngredients(a.activeIngredient)),
        ),
      ].slice(0, 8)
    : [];

  const similarInBranch = [];
  const availableInOtherBranches = [];

  // Step 3: Match active ingredients against current pharmacy's inventory
  if (shouldSearchSimilar && ingredientTerms.length > 0) {
    const ingredientRegexes = ingredientTerms
      .map((term) => buildMultilingualRegex(term, 80))
      .filter(Boolean);

    if (ingredientRegexes.length > 0) {
      const candidateMeds = await MedicineModel.find({
        status: MedicineStatusEnum.ACTIVE,
        _id: { $nin: [...directMedIds].map(toObjectId) },
        $and: [
          {
            $or: [
              { scope: "global", ownerId: null },
              { scope: "tenant", ownerId: user.ownerId },
            ],
          },
          {
            $or: ingredientRegexes.flatMap((rx) => [
              { activeIngredient: rx },
              { genericName: rx },
            ]),
          },
        ],
      })
        .select(
          "brandName brandNameAr genericName barcode concentration dosageForm manufacturer activeIngredient catalogRefId isStripBased stripsPerPack packagingType defaultSellingPriceMinor defaultStripSellingPriceMinor",
        )
        .limit(40)
        .lean();

      if (candidateMeds.length > 0) {
        const settings = await getTenantSettings(user.ownerId);
        const todayStart = startOfTodayUtc(settings.timezone);
        const candIds = candidateMeds.map((m) => m._id);
        const bid = toObjectId(branchId);

        const [branchStocks, branchBatches] = await Promise.all([
          PharmacyStockModel.find({
            ownerId: user.ownerId,
            branchId: bid,
            medicineId: { $in: candIds },
            availableQuantity: { $gt: 0 },
          }).lean(),
          StockBatchModel.find({
            ownerId: user.ownerId,
            branchId: bid,
            medicineId: { $in: candIds },
            status: BatchStatusEnum.ACTIVE,
            remainingQuantity: { $gt: 0 },
            expiryDate: { $gt: todayStart },
          })
            .select("medicineId batchNumber expiryDate remainingQuantity")
            .sort({ expiryDate: 1 })
            .lean(),
        ]);

        const stockByMed = new Map(
          branchStocks.map((s) => [String(s.medicineId), s]),
        );
        const batchesByMed = new Map();
        for (const b of branchBatches) {
          const k = String(b.medicineId);
          if (!batchesByMed.has(k)) batchesByMed.set(k, []);
          batchesByMed.get(k).push(b);
        }

        const primaryAnchor = anchors[0] ?? null;

        for (const cand of candidateMeds) {
          const st = stockByMed.get(String(cand._id));
          if (!st || st.availableQuantity <= 0) continue;

          // Score against best matching reference anchor
          let bestSim = {
            isSimilar: false,
            score: 0,
            sameActiveIngredient: false,
            sameStrength: false,
            sameDosageForm: false,
            matchedIngredients: [],
          };
          for (const anc of anchors) {
            const sim = scoreClinicalSimilarity(anc, cand);
            if (sim.score > bestSim.score) bestSim = sim;
          }
          if (!bestSim.isSimilar) continue;

          const nearInfo = evaluateNearExpiry(
            batchesByMed.get(String(cand._id)) ?? [],
            settings.posNearExpiryAlertDays ?? 90,
            settings.timezone,
          );
          const decomp = decomposeStockUnits(
            st.availableQuantity,
            cand.isStripBased,
            cand.stripsPerPack,
          );

          similarInBranch.push({
            ...cand,
            availableQuantity: st.availableQuantity,
            availableCompletePacks: decomp.completePacks,
            availableLooseStrips: decomp.looseStrips,
            sellingPriceMinor:
              st.sellingPriceMinor || cand.defaultSellingPriceMinor || 0,
            stripSellingPriceMinor:
              st.stripSellingPriceMinor || cand.defaultStripSellingPriceMinor || 0,
            nearestExpiryDate: st.nearestExpiryDate ?? null,
            nearestEligibleBatch: nearInfo.nearestEligibleBatch,
            daysUntilExpiry: nearInfo.daysUntilExpiry,
            isNearExpiry: nearInfo.isNearExpiry,
            matchType: "similar",
            sellable: true,
            similarity: {
              ...bestSim,
              referenceName: primaryAnchor?.nameEn || primaryAnchor?.brandName || null,
            },
          });
        }

        similarInBranch.sort((a, b) => {
          const scoreDiff = (b.similarity?.score ?? 0) - (a.similarity?.score ?? 0);
          if (scoreDiff !== 0) return scoreDiff;
          return (b.availableQuantity ?? 0) - (a.availableQuantity ?? 0);
        });
      }
    }
  }

  // Step 3b: Other branches of the SAME tenant (ONLY for medicines unavailable in current branch!)
  const canViewCrossBranch =
    user.role === RoleEnum.OWNER ||
    user.permissions?.canSearchCrossBranch !== false;

  if (canViewCrossBranch && outOfStockInBranch.length > 0) {
    const otherBranches = await PharmacyModel.find({
      ownerId: user.ownerId,
      status: BranchStatusEnum.ACTIVE,
      _id: { $ne: toObjectId(branchId) },
    })
      .select("_id name phone")
      .lean();

    if (otherBranches.length > 0) {
      const availableInCurrentIds = new Set([
        ...exactInBranch.map((m) => String(m._id)),
        ...similarInBranch.map((m) => String(m._id)),
      ]);
      const targetMedIds = outOfStockInBranch
        .map((m) => m._id)
        .filter((id) => !availableInCurrentIds.has(String(id)))
        .slice(0, 20);

      if (targetMedIds.length > 0) {
        const otherBranchMap = new Map(
          otherBranches.map((b) => [String(b._id), b]),
        );
        const otherStocks = await PharmacyStockModel.find({
          ownerId: user.ownerId,
          branchId: { $in: otherBranches.map((b) => b._id) },
          medicineId: { $in: targetMedIds },
          availableQuantity: { $gt: 0 },
        })
          .populate(
            "medicineId",
            "brandName brandNameAr activeIngredient concentration dosageForm manufacturer",
          )
          .limit(20)
          .lean();

        for (const s of otherStocks) {
          const b = otherBranchMap.get(String(s.branchId));
          const m = s.medicineId;
          if (!b || !m) continue;
          availableInOtherBranches.push({
            medicineId: String(m._id),
            brandName: m.brandName,
            brandNameAr: m.brandNameAr ?? null,
            activeIngredient: m.activeIngredient ?? null,
            concentration: m.concentration ?? null,
            dosageForm: m.dosageForm ?? null,
            manufacturer: m.manufacturer ?? null,
            branchId: String(b._id),
            branchName: b.name,
            availableQuantity: s.availableQuantity,
            sellingPriceMinor: s.sellingPriceMinor ?? 0,
            matchType: directMedIds.has(String(m._id))
              ? "exact_other_branch"
              : "similar_other_branch",
            sellable: false,
          });
        }
      }
    }
  }

  // Step 4: Separate Egyptian Reference Catalog items not already in the pharmacy's direct results
  // (deduplicates against BOTH exactInBranch and outOfStockInBranch by catalogRefId, English name, and Arabic name)
  const directBrandNamesEn = new Set(
    directMatches
      .map((m) => normalizeClinicalToken(m.brandName))
      .filter(Boolean),
  );
  const directBrandNamesAr = new Set(
    directMatches
      .map((m) => normalizeClinicalToken(m.brandNameAr))
      .filter(Boolean),
  );
  const referenceOnly = catalogRows
    .filter((c) => {
      if (directCatalogRefIds.has(String(c._id))) {
        return false;
      }
      const refNormNameEn = normalizeClinicalToken(c.nameEn);
      if (refNormNameEn && directBrandNamesEn.has(refNormNameEn)) {
        return false;
      }
      const refNormNameAr = normalizeClinicalToken(c.nameAr);
      if (refNormNameAr && directBrandNamesAr.has(refNormNameAr)) {
        return false;
      }
      return true;
    })
    .slice(0, limit)
    .map((c) => ({
      catalogId: String(c._id),
      nameEn: c.nameEn,
      nameAr: c.nameAr || "",
      activeIngredient: c.activeIngredient || c.scientificName || "",
      strength: c.strength || "",
      dosageForm: c.dosageForm || "",
      manufacturer: c.manufacturer || "",
      barcode:
        c.barcode ||
        c.normalizedBarcode ||
        (Array.isArray(c.barcodes) ? c.barcodes[0] : "") ||
        "",
      referencePriceMinor: c.referencePriceMinor ?? 0,
      isStripBased: Boolean(c.isStripBased),
      stripsPerPack: c.stripsPerPack ?? 1,
      packagingType: c.packagingType || "whole_pack",
      matchType: "reference_only",
      inStock: false,
      sellable: false,
    }));

  return {
    query: q,
    exactInBranch: exactInBranch.slice(0, limit),
    outOfStockInBranch: outOfStockInBranch.slice(0, limit),
    similarInBranch: similarInBranch.slice(0, limit),
    availableInOtherBranches: availableInOtherBranches.slice(0, limit),
    referenceOnly,
    catalogSearched: true,
  };
};
