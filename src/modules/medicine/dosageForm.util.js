import { DosageFormEnum, PackagingTypeEnum } from "../../common/enum/index.js";
import { BadRequestException } from "../../common/exceptions/index.js";
import { escapeRegex } from "../../common/utils/index.js";

export const CANONICAL_DOSAGE_FORMS = Object.values(DosageFormEnum);

const ALIAS_MAP = new Map([
  // English canonical & common plural / abbreviated forms
  ["tablet", DosageFormEnum.TABLET],
  ["tablets", DosageFormEnum.TABLET],
  ["tab", DosageFormEnum.TABLET],
  ["tabs", DosageFormEnum.TABLET],
  ["caplet", DosageFormEnum.TABLET],
  ["caplets", DosageFormEnum.TABLET],
  ["capsule", DosageFormEnum.CAPSULE],
  ["capsules", DosageFormEnum.CAPSULE],
  ["cap", DosageFormEnum.CAPSULE],
  ["caps", DosageFormEnum.CAPSULE],
  ["syrup", DosageFormEnum.SYRUP],
  ["syrups", DosageFormEnum.SYRUP],
  ["injection", DosageFormEnum.INJECTION],
  ["injections", DosageFormEnum.INJECTION],
  ["inj", DosageFormEnum.INJECTION],
  ["cream", DosageFormEnum.CREAM],
  ["creams", DosageFormEnum.CREAM],
  ["ointment", DosageFormEnum.OINTMENT],
  ["ointments", DosageFormEnum.OINTMENT],
  ["oint", DosageFormEnum.OINTMENT],
  ["suppository", DosageFormEnum.SUPPOSITORY],
  ["suppositories", DosageFormEnum.SUPPOSITORY],
  ["supp", DosageFormEnum.SUPPOSITORY],
  ["ovule", DosageFormEnum.SUPPOSITORY],
  ["ovules", DosageFormEnum.SUPPOSITORY],
  ["drops", DosageFormEnum.DROPS],
  ["drop", DosageFormEnum.DROPS],
  ["spray", DosageFormEnum.SPRAY],
  ["sprays", DosageFormEnum.SPRAY],
  ["suspension", DosageFormEnum.SUSPENSION],
  ["susp", DosageFormEnum.SUSPENSION],
  ["gel", DosageFormEnum.GEL],
  ["gels", DosageFormEnum.GEL],
  ["sachet", DosageFormEnum.SACHET],
  ["sachets", DosageFormEnum.SACHET],
  ["ampoule", DosageFormEnum.AMPOULE],
  ["ampoules", DosageFormEnum.AMPOULE],
  ["amp", DosageFormEnum.AMPOULE],
  ["vial", DosageFormEnum.VIAL],
  ["vials", DosageFormEnum.VIAL],
  ["inhaler", DosageFormEnum.INHALER],
  ["inhalers", DosageFormEnum.INHALER],
  ["lotion", DosageFormEnum.LOTION],
  ["solution", DosageFormEnum.SOLUTION],
  ["soln", DosageFormEnum.SOLUTION],
  ["powder", DosageFormEnum.POWDER],
  ["other", DosageFormEnum.OTHER],
  // Arabic aliases
  ["أقراص", DosageFormEnum.TABLET],
  ["اقراص", DosageFormEnum.TABLET],
  ["قرص", DosageFormEnum.TABLET],
  ["كبسولات", DosageFormEnum.CAPSULE],
  ["كبسولة", DosageFormEnum.CAPSULE],
  ["شراب", DosageFormEnum.SYRUP],
  ["حقن", DosageFormEnum.INJECTION],
  ["حقنة", DosageFormEnum.INJECTION],
  ["كريم", DosageFormEnum.CREAM],
  ["مرهم", DosageFormEnum.OINTMENT],
  ["لبوس", DosageFormEnum.SUPPOSITORY],
  ["تحاميل", DosageFormEnum.SUPPOSITORY],
  ["نقط", DosageFormEnum.DROPS],
  ["قطرة", DosageFormEnum.DROPS],
  ["بخاخ", DosageFormEnum.SPRAY],
  ["معلق", DosageFormEnum.SUSPENSION],
  ["جل", DosageFormEnum.GEL],
  ["أكياس", DosageFormEnum.SACHET],
  ["فوار", DosageFormEnum.SACHET],
  ["أمبول", DosageFormEnum.AMPOULE],
  ["فيال", DosageFormEnum.VIAL],
  ["لوشن", DosageFormEnum.LOTION],
  ["محلول", DosageFormEnum.SOLUTION],
  ["بودرة", DosageFormEnum.POWDER],
  ["أخرى", DosageFormEnum.OTHER],
]);

const TUBE_PATTERN = /^(?:tubes?|أنبوب|انبوب)$/i;

/**
 * Normalizes a dosage form input string to its canonical `DosageFormEnum` value.
 * - Rejects standalone "Tube" on new writes when `rejectTube: true`.
 * - Preserves unknown custom strings gracefully if `allowCustom: true` (for legacy/OCR compatibility).
 */
export const normalizeDosageForm = (
  raw,
  { rejectTube = false, allowCustom = true } = {},
) => {
  if (raw === undefined || raw === null) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) return "";

  if (TUBE_PATTERN.test(trimmed)) {
    if (rejectTube) {
      throw BadRequestException({
        message:
          "Tube is no longer a standalone dosage form. Please choose Cream, Ointment, Gel, or another specific dosage form.",
      });
    }
    return trimmed;
  }

  const mapped = ALIAS_MAP.get(trimmed.toLowerCase());
  if (mapped) return mapped;

  if (!allowCustom) {
    throw BadRequestException({
      message: `Unsupported dosage form "${trimmed}"`,
    });
  }
  return trimmed;
};

/**
 * Safely classifies a legacy "Tube" (or `packagingType: "tube"`) medicine record
 * using its actual English/Arabic names and dosage form.
 * NEVER blindly forces unclassifiable Tube records into Cream or Ointment.
 */
export const classifyLegacyTubeRecord = ({
  dosageForm = "",
  brandName = "",
  brandNameAr = "",
  packagingType = "",
} = {}) => {
  const combined = `${dosageForm || ""} ${brandName || ""} ${brandNameAr || ""}`;
  const hasCream = /\bcreams?\b|كريم/i.test(combined);
  const hasOintment = /\boint(?:ments?)?\b|مرهم/i.test(combined);
  const hasGel = /\bgels?\b|جل/i.test(combined);
  const hasSupp = /\bsupp(?:ositor(?:y|ies))?\b|لبوس|تحاميل/i.test(combined);

  if (hasCream && !hasOintment) {
    return {
      classified: true,
      dosageForm: DosageFormEnum.CREAM,
      packagingType: PackagingTypeEnum.CREAM,
      dosageFormReviewRequired: false,
      legacyDosageForm: dosageForm || packagingType || "Tube",
    };
  }
  if (hasOintment && !hasCream) {
    return {
      classified: true,
      dosageForm: DosageFormEnum.OINTMENT,
      packagingType: PackagingTypeEnum.OINTMENT,
      dosageFormReviewRequired: false,
      legacyDosageForm: dosageForm || packagingType || "Tube",
    };
  }
  if (hasGel && !hasCream && !hasOintment) {
    return {
      classified: true,
      dosageForm: DosageFormEnum.GEL,
      packagingType: PackagingTypeEnum.OTHER,
      dosageFormReviewRequired: false,
      legacyDosageForm: dosageForm || packagingType || "Tube",
    };
  }
  if (hasSupp && !hasCream && !hasOintment) {
    return {
      classified: true,
      dosageForm: DosageFormEnum.SUPPOSITORY,
      packagingType: PackagingTypeEnum.SUPPOSITORY,
      dosageFormReviewRequired: false,
      legacyDosageForm: dosageForm || packagingType || "Tube",
    };
  }

  // Unclassifiable or ambiguous (e.g., mentions neither or mentions both):
  // Preserve original value in `legacyDosageForm` and flag for human review!
  return {
    classified: false,
    dosageForm: TUBE_PATTERN.test(String(dosageForm || "").trim())
      ? DosageFormEnum.OTHER
      : normalizeDosageForm(dosageForm, { rejectTube: false }) || DosageFormEnum.OTHER,
    packagingType: PackagingTypeEnum.OTHER,
    dosageFormReviewRequired: true,
    legacyDosageForm: String(dosageForm || packagingType || "Tube").trim(),
  };
};

/**
 * Builds a MongoDB regex filter matching both canonical singular dosage forms
 * and legacy plural values (e.g., filtering by "Tablet" matches "Tablet" and "Tablets";
 * filtering by "Suppository" matches "Suppository" and "Suppositories").
 */
export const buildDosageFormFilterRegex = (rawQuery) => {
  const canonical = normalizeDosageForm(rawQuery, { rejectTube: false });
  if (!canonical) return null;

  const variantsByCanonical = {
    [DosageFormEnum.TABLET]: ["Tablet", "Tablets", "Tab", "Tabs"],
    [DosageFormEnum.CAPSULE]: ["Capsule", "Capsules", "Cap", "Caps"],
    [DosageFormEnum.SYRUP]: ["Syrup", "Syrups"],
    [DosageFormEnum.INJECTION]: ["Injection", "Injections", "Inj"],
    [DosageFormEnum.CREAM]: ["Cream", "Creams"],
    [DosageFormEnum.OINTMENT]: ["Ointment", "Ointments", "Oint"],
    [DosageFormEnum.SUPPOSITORY]: ["Suppository", "Suppositories", "Supp"],
    [DosageFormEnum.DROPS]: ["Drops", "Drop"],
    [DosageFormEnum.SPRAY]: ["Spray", "Sprays"],
    [DosageFormEnum.SUSPENSION]: ["Suspension", "Susp"],
    [DosageFormEnum.GEL]: ["Gel", "Gels"],
    [DosageFormEnum.SACHET]: ["Sachet", "Sachets"],
    [DosageFormEnum.AMPOULE]: ["Ampoule", "Ampoules"],
    [DosageFormEnum.VIAL]: ["Vial", "Vials"],
    [DosageFormEnum.INHALER]: ["Inhaler", "Inhalers"],
    [DosageFormEnum.LOTION]: ["Lotion"],
    [DosageFormEnum.SOLUTION]: ["Solution", "Soln"],
    [DosageFormEnum.POWDER]: ["Powder"],
    [DosageFormEnum.OTHER]: ["Other"],
  };

  const variants = variantsByCanonical[canonical];
  if (variants) {
    return new RegExp(`^(?:${variants.map(escapeRegex).join("|")})$`, "i");
  }
  return new RegExp(escapeRegex(canonical), "i");
};
