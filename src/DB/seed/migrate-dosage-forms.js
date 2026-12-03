/**
 * Safe, idempotent migration for:
 * 1. Medicine & Reference Catalog Dosage Forms + Tube Packaging Separation:
 *    - Existing Cream stays `Cream` / `packagingType: "cream"`.
 *    - Existing Ointment stays `Ointment` / `packagingType: "ointment"`.
 *    - Legacy plurals (`Tablets` -> `Tablet`, `Capsules` -> `Capsule`, `Suppositories` -> `Suppository`, etc.) normalized.
 *    - Existing `Tube` records (`dosageForm` matching Tube or `packagingType === "tube"`) are classified ONLY
 *      when reliable medicine name/form evidence identifies Cream, Ointment, Gel, or Suppository.
 *    - Unclassifiable/ambiguous `Tube` records are NEVER blindly coerced to Cream or Ointment:
 *      their original value is preserved in `legacyDosageForm` and `dosageFormReviewRequired: true` is set!
 * 2. Customer Classification Default Backfill:
 *    - Existing customers without `customerType` default safely to `"individual"`.
 *
 * Usage:
 *   node src/DB/seed/migrate-dosage-forms.js          # dry-run (default, zero DB writes)
 *   node src/DB/seed/migrate-dosage-forms.js --apply  # apply safe idempotent updates
 */
import { CustomerTypeEnum, PackagingTypeEnum } from "../../common/enum/index.js";
import {
  classifyLegacyTubeRecord,
  normalizeDosageForm,
} from "../../modules/medicine/dosageForm.util.js";
import { connectDB, disconnectDB } from "../connection.db.js";
import {
  CustomerModel,
  MedicineCatalogModel,
  MedicineModel,
} from "../models/index.js";

const apply = process.argv.includes("--apply");
const TUBE_RX = /^(?:tubes?|أنبوب|انبوب)$/i;

const computeMedicineUpdate = (doc, isCatalog = false) => {
  const brandName = isCatalog ? doc.nameEn : doc.brandName;
  const brandNameAr = isCatalog ? doc.nameAr : doc.brandNameAr;
  const rawForm = String(doc.dosageForm || "").trim();
  const rawPkg = String(doc.packagingType || "").trim();

  const isLegacyTube = TUBE_RX.test(rawForm) || rawPkg === "tube";
  if (isLegacyTube) {
    const res = classifyLegacyTubeRecord({
      dosageForm: rawForm,
      brandName,
      brandNameAr,
      packagingType: rawPkg,
    });
    return {
      kind: res.classified ? "tube_classified" : "tube_flagged_for_review",
      patch: {
        dosageForm: res.dosageForm,
        packagingType: res.packagingType,
        legacyDosageForm: doc.legacyDosageForm || res.legacyDosageForm,
        dosageFormReviewRequired: res.dosageFormReviewRequired,
      },
    };
  }

  const normalizedForm = rawForm
    ? normalizeDosageForm(rawForm, { rejectTube: false })
    : rawForm;
  const patch = {};
  if (normalizedForm && normalizedForm !== rawForm) {
    patch.dosageForm = normalizedForm;
  }
  if (normalizedForm === "Cream" && rawPkg !== PackagingTypeEnum.CREAM) {
    patch.packagingType = PackagingTypeEnum.CREAM;
  } else if (normalizedForm === "Ointment" && rawPkg !== PackagingTypeEnum.OINTMENT) {
    patch.packagingType = PackagingTypeEnum.OINTMENT;
  } else if (
    normalizedForm === "Suppository" &&
    rawPkg !== PackagingTypeEnum.SUPPOSITORY
  ) {
    patch.packagingType = PackagingTypeEnum.SUPPOSITORY;
  }

  if (Object.keys(patch).length === 0) return null;
  return { kind: "normalized", patch };
};

const run = async () => {
  await connectDB();
  try {
    const report = {
      mode: apply ? "APPLIED" : "DRY_RUN",
      medicines: {
        scanned: 0,
        normalized: 0,
        tubeClassified: 0,
        tubeFlaggedForReview: 0,
        flaggedSamples: [],
      },
      catalog: {
        scanned: 0,
        normalized: 0,
        tubeClassified: 0,
        tubeFlaggedForReview: 0,
      },
      customers: {
        missingTypeCount: 0,
        updatedToIndividual: 0,
      },
    };

    // 1. Medicines collection
    const medCursor = MedicineModel.find({})
      .select("_id brandName brandNameAr dosageForm legacyDosageForm packagingType")
      .lean()
      .cursor();
    const medOps = [];
    for await (const doc of medCursor) {
      report.medicines.scanned++;
      const plan = computeMedicineUpdate(doc, false);
      if (!plan) continue;
      if (plan.kind === "normalized") report.medicines.normalized++;
      else if (plan.kind === "tube_classified") report.medicines.tubeClassified++;
      else {
        report.medicines.tubeFlaggedForReview++;
        if (report.medicines.flaggedSamples.length < 25) {
          report.medicines.flaggedSamples.push({
            _id: String(doc._id),
            brandName: doc.brandName,
            originalDosageForm: doc.dosageForm,
            originalPackagingType: doc.packagingType,
          });
        }
      }
      medOps.push({
        updateOne: { filter: { _id: doc._id }, update: { $set: plan.patch } },
      });
      if (apply && medOps.length >= 500) {
        await MedicineModel.bulkWrite(medOps, { ordered: false });
        medOps.length = 0;
      }
    }
    if (apply && medOps.length > 0) {
      await MedicineModel.bulkWrite(medOps, { ordered: false });
    }

    // 2. MedicineCatalog collection
    const catCursor = MedicineCatalogModel.find({})
      .select("_id nameEn nameAr dosageForm legacyDosageForm packagingType")
      .lean()
      .cursor();
    const catOps = [];
    for await (const doc of catCursor) {
      report.catalog.scanned++;
      const plan = computeMedicineUpdate(doc, true);
      if (!plan) continue;
      if (plan.kind === "normalized") report.catalog.normalized++;
      else if (plan.kind === "tube_classified") report.catalog.tubeClassified++;
      else report.catalog.tubeFlaggedForReview++;

      catOps.push({
        updateOne: { filter: { _id: doc._id }, update: { $set: plan.patch } },
      });
      if (apply && catOps.length >= 1000) {
        await MedicineCatalogModel.bulkWrite(catOps, { ordered: false });
        catOps.length = 0;
      }
    }
    if (apply && catOps.length > 0) {
      await MedicineCatalogModel.bulkWrite(catOps, { ordered: false });
    }

    // 3. Customers collection — default missing customerType to "individual"
    const missingCustFilter = {
      $or: [
        { customerType: { $exists: false } },
        { customerType: null },
        { customerType: "" },
      ],
    };
    report.customers.missingTypeCount =
      await CustomerModel.countDocuments(missingCustFilter);
    if (apply && report.customers.missingTypeCount > 0) {
      const custRes = await CustomerModel.updateMany(missingCustFilter, {
        $set: { customerType: CustomerTypeEnum.INDIVIDUAL },
      });
      report.customers.updatedToIndividual = custRes.modifiedCount ?? 0;
    }

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await disconnectDB();
  }
};

run().catch((err) => {
  console.error("Dosage form & customer type migration failed:", err);
  process.exit(1);
});
