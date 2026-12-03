import { PackagingTypeEnum, SaleUnitEnum } from "../../common/enum/index.js";
import { BadRequestException } from "../../common/exceptions/index.js";
import { divRoundHalfUp } from "../accounting/money.js";

/**
 * Strict non-strip dosage forms: NEVER auto-classified as strip-based even if
 * the raw source `units` column has >= 2 (e.g., 5 ampoules, 20 sachets, noisy cream/syrup rows).
 */
const NON_STRIP_FORM_PATTERNS = [
  [/\b(?:oint(?:ments?)?)\b|مرهم/i, PackagingTypeEnum.OINTMENT],
  [/\b(?:creams?)\b|كريم/i, PackagingTypeEnum.CREAM],
  [/\b(?:gels?|balm|paste|foam)\b|جل/i, PackagingTypeEnum.OTHER],
  [/\b(?:syrup|susp(?:ension)?|elixir|solution|soln|drops?|spray|mouthwash|gargle|lotion|shampoo|wash|cleanser|serum|oil|inhaler|nebule|enema|bottle)\b|شراب|معلق|نقط|قطرة|بخاخ|لوشن|غسول|شامبو|زجاجة/i, PackagingTypeEnum.BOTTLE],
  [/\b(?:amp(?:oule)?s?|inj(?:ection)?|infusion|syringe|prefilled|pen|cartridge)\b|أمبول|امبول|حقن|حقنة/i, PackagingTypeEnum.AMPOULE],
  [/\b(?:vials?)\b|فيال/i, PackagingTypeEnum.VIAL],
  [/\b(?:sachets?|powder|granules?|effervescent\s+salt)\b|أكياس|كيس|فوار|بودرة/i, PackagingTypeEnum.SACHET],
  [/\b(?:supp(?:ositor(?:y|ies))?|ovules?|pessar(?:y|ies))\b|لبوس|تحاميل/i, PackagingTypeEnum.SUPPOSITORY],
  [/\b(?:tubes?|jars?|patch(?:es)?|soap)\b|أنبوب|لاصقة|صابون/i, PackagingTypeEnum.WHOLE_PACK],
];

/**
 * Strip-eligible oral solid dosage forms (tablets, capsules, caplets, pills, lozenges).
 */
const STRIP_ELIGIBLE_PATTERN =
  /\b(?:f\.?c\.?\s*tabs?|e\.?c\.?\s*tabs?|s\.?r\.?\s*tabs?|c\.?r\.?\s*tabs?|chew\.?\s*tabs?|tabs?|tablets?|h\.?g\.?\s*caps?|caps?|capsules?|caplets?|pills?|lozenges?|dragees?|blisters?|strips?)\b|أقراص|اقراص|قرص|كبسولات|كبسولة|شريط|شرائط/i;

/**
 * Classifies packaging configuration from medicine name, Arabic name, dosage form, and source `units`.
 * - Never auto-classifies creams, syrups, ampoules, vials, sachets, suppositories, etc. as strip-based.
 * - Only defaults `isStripBased: true` when the medicine is a strip-eligible solid oral form AND `units >= 2`.
 */
export const classifyMedicinePackaging = ({
  nameEn = "",
  nameAr = "",
  dosageForm = "",
  units = 1,
} = {}) => {
  const combined = `${dosageForm || ""} ${nameEn || ""} ${nameAr || ""}`.trim();
  const parsedUnits = Math.max(1, parseInt(String(units ?? 1), 10) || 1);

  for (const [rx, pkgType] of NON_STRIP_FORM_PATTERNS) {
    if (rx.test(combined)) {
      return {
        isStripBased: false,
        stripsPerPack: 1,
        packagingType: pkgType,
      };
    }
  }

  if (STRIP_ELIGIBLE_PATTERN.test(combined) && parsedUnits >= 2 && parsedUnits <= 100) {
    return {
      isStripBased: true,
      stripsPerPack: parsedUnits,
      packagingType: PackagingTypeEnum.STRIP_PACK,
    };
  }

  return {
    isStripBased: false,
    stripsPerPack: 1,
    packagingType: PackagingTypeEnum.WHOLE_PACK,
  };
};

/**
 * Normalizes and validates explicit employee/API packaging fields.
 * Enforces:
 * - Non-strip medicines ALWAYS have `stripsPerPack = 1`.
 * - Strip-based medicines MUST have integer `stripsPerPack >= 2`.
 */
export const normalizePackagingInput = (
  input = {},
  fallback = {
    isStripBased: false,
    stripsPerPack: 1,
    unitsPerStrip: null,
    packagingType: PackagingTypeEnum.WHOLE_PACK,
  },
) => {
  const hasExplicitBool = typeof input.isStripBased === "boolean";
  let isStripBased = hasExplicitBool
    ? input.isStripBased
    : Boolean(fallback.isStripBased);

  let stripsPerPack =
    input.stripsPerPack !== undefined && input.stripsPerPack !== null
      ? Math.trunc(Number(input.stripsPerPack))
      : Math.trunc(Number(fallback.stripsPerPack ?? 1));

  if (!Number.isSafeInteger(stripsPerPack) || stripsPerPack < 1 || stripsPerPack > 100) {
    throw BadRequestException({
      message: "stripsPerPack must be an integer between 1 and 100",
    });
  }

  // If employee explicitly passed stripsPerPack >= 2 without passing isStripBased: false, treat as strip-based
  if (!hasExplicitBool && input.stripsPerPack !== undefined && stripsPerPack >= 2) {
    isStripBased = true;
  }

  if (!isStripBased) {
    stripsPerPack = 1;
  } else if (stripsPerPack < 2) {
    throw BadRequestException({
      message: "Strip-based medicines must have at least 2 strips per package",
    });
  }

  let unitsPerStrip =
    input.unitsPerStrip !== undefined ? input.unitsPerStrip : (fallback.unitsPerStrip ?? null);
  if (unitsPerStrip !== null && unitsPerStrip !== undefined) {
    unitsPerStrip = Math.trunc(Number(unitsPerStrip));
    if (!Number.isSafeInteger(unitsPerStrip) || unitsPerStrip < 1 || unitsPerStrip > 1000) {
      throw BadRequestException({
        message: "unitsPerStrip must be a positive integer",
      });
    }
  } else {
    unitsPerStrip = null;
  }

  let packagingType =
    input.packagingType ||
    fallback.packagingType ||
    (isStripBased ? PackagingTypeEnum.STRIP_PACK : PackagingTypeEnum.WHOLE_PACK);

  if (isStripBased && packagingType === PackagingTypeEnum.WHOLE_PACK) {
    packagingType = PackagingTypeEnum.STRIP_PACK;
  } else if (!isStripBased && packagingType === PackagingTypeEnum.STRIP_PACK) {
    packagingType = PackagingTypeEnum.WHOLE_PACK;
  }

  return {
    isStripBased,
    stripsPerPack,
    unitsPerStrip,
    packagingType,
  };
};

/**
 * Resolves effective selling price for 1 strip in minor units:
 * 1. Explicit branch override (`branchStripPriceMinor`)
 * 2. Explicit tenant override (`tenantStripPriceMinor`)
 * 3. Medicine default override (`medStripPriceMinor`)
 * 4. Calculated via `divRoundHalfUp(packSellingPriceMinor, stripsPerPack)`
 */
export const resolveEffectiveStripPriceMinor = ({
  packSellingPriceMinor = 0,
  stripsPerPack = 1,
  branchStripPriceMinor = null,
  tenantStripPriceMinor = null,
  medStripPriceMinor = null,
}) => {
  const s = Math.max(1, Math.trunc(Number(stripsPerPack) || 1));
  if (s <= 1) return Math.max(0, Math.trunc(Number(packSellingPriceMinor) || 0));

  for (const override of [branchStripPriceMinor, tenantStripPriceMinor, medStripPriceMinor]) {
    if (override !== null && override !== undefined && Number.isSafeInteger(override) && override > 0) {
      return override;
    }
  }
  return divRoundHalfUp(Math.max(0, Math.trunc(Number(packSellingPriceMinor) || 0)), s);
};

/**
 * Decomposes an integer base-unit stock quantity into complete packages + remaining loose strips.
 * Example: 29 base units with stripsPerPack = 3 => { completePacks: 9, looseStrips: 2, totalBaseUnits: 29 }
 */
export const decomposeStockUnits = (totalBaseUnits = 0, stripsPerPack = 1, isStripBased = false) => {
  const total = Math.max(0, Math.trunc(Number(totalBaseUnits) || 0));
  const s = isStripBased ? Math.max(2, Math.trunc(Number(stripsPerPack) || 1)) : 1;
  if (!isStripBased || s <= 1) {
    return {
      isStripBased: false,
      stripsPerPack: 1,
      totalBaseUnits: total,
      completePacks: total,
      looseStrips: 0,
    };
  }
  return {
    isStripBased: true,
    stripsPerPack: s,
    totalBaseUnits: total,
    completePacks: Math.floor(total / s),
    looseStrips: total % s,
  };
};

/**
 * Computes exact POS sale line deduction (in integer base units) and exact gross price (minor units),
 * supporting both complete-pack sales and strip sales with zero rounding drift on pack sales.
 */
export const resolveSaleItemUnitsAndPricing = ({
  isStripBased = false,
  stripsPerPack = 1,
  packSellingPriceMinor = 0,
  stripSellingPriceMinor = null,
  saleUnit,
  saleQuantity,
  legacyQuantity,
}) => {
  const effectiveStrips = isStripBased ? Math.max(2, Math.trunc(Number(stripsPerPack) || 1)) : 1;
  const resolvedStripPrice = resolveEffectiveStripPriceMinor({
    packSellingPriceMinor,
    stripsPerPack: effectiveStrips,
    branchStripPriceMinor: stripSellingPriceMinor,
  });

  // Non-strip medicine: always sold in whole packs (1 base unit = 1 pack)
  if (!isStripBased || effectiveStrips <= 1) {
    if (saleUnit === SaleUnitEnum.STRIP) {
      throw BadRequestException({
        message: "This medicine is not strip-based and cannot be sold by strip",
      });
    }
    const qty = Math.trunc(Number(saleQuantity ?? legacyQuantity ?? 0));
    if (!Number.isSafeInteger(qty) || qty < 1) {
      throw BadRequestException({ message: "Sale quantity must be at least 1" });
    }
    return {
      saleUnit: SaleUnitEnum.PACK,
      saleQuantity: qty,
      baseQuantity: qty,
      stripsPerPackSnapshot: 1,
      saleUnitPriceMinor: packSellingPriceMinor,
      unitSellingPriceMinor: packSellingPriceMinor,
      lineGrossMinor: qty * packSellingPriceMinor,
    };
  }

  // Strip-based medicine:
  // If explicit `saleUnit` provided:
  if (saleUnit === SaleUnitEnum.PACK) {
    const qtyPacks = Math.trunc(Number(saleQuantity ?? legacyQuantity ?? 0));
    if (!Number.isSafeInteger(qtyPacks) || qtyPacks < 1) {
      throw BadRequestException({ message: "Sale quantity must be at least 1" });
    }
    const baseQuantity = qtyPacks * effectiveStrips;
    return {
      saleUnit: SaleUnitEnum.PACK,
      saleQuantity: qtyPacks,
      baseQuantity,
      stripsPerPackSnapshot: effectiveStrips,
      saleUnitPriceMinor: packSellingPriceMinor,
      unitSellingPriceMinor: resolvedStripPrice,
      lineGrossMinor: qtyPacks * packSellingPriceMinor,
    };
  }

  // Default for strip-based when `saleUnit === "strip"` OR legacy caller sent base-unit `quantity`:
  const qtyStrips = Math.trunc(Number(saleQuantity ?? legacyQuantity ?? 0));
  if (!Number.isSafeInteger(qtyStrips) || qtyStrips < 1) {
    throw BadRequestException({ message: "Sale quantity must be at least 1" });
  }
  return {
    saleUnit: SaleUnitEnum.STRIP,
    saleQuantity: qtyStrips,
    baseQuantity: qtyStrips,
    stripsPerPackSnapshot: effectiveStrips,
    saleUnitPriceMinor: resolvedStripPrice,
    unitSellingPriceMinor: resolvedStripPrice,
    lineGrossMinor: qtyStrips * resolvedStripPrice,
  };
};
