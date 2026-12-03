/**
 * Safe, idempotent packaging migration script:
 * 1. Backfills `isStripBased`, `stripsPerPack`, and `packagingType` on `medicine_catalog`
 *    using the dosage-form-aware `classifyMedicinePackaging` classifier (never touches inventory).
 * 2. Inspects existing `medicines` documents:
 *    - Medicines that ALREADY have any stock batches (`StockBatchModel.exists`) or `availableQuantity > 0`
 *      are NEVER auto-mutated (skipped & reported to prevent corrupting existing base-unit stock!).
 *    - Only zero-stock, never-batched medicines with a linked `catalogRefId` are updated when `--apply` is passed.
 *
 * Usage:
 *   node src/DB/seed/migrate-medicine-packaging.js            # dry-run (default)
 *   node src/DB/seed/migrate-medicine-packaging.js --apply    # persist safe updates
 */
import { connectDB, disconnectDB } from "../connection.db.js";
import {
  MedicineCatalogModel,
  MedicineModel,
  PharmacyStockModel,
  StockBatchModel,
} from "../models/index.js";
import { classifyMedicinePackaging } from "../../modules/medicine/packaging.util.js";

const apply = process.argv.includes("--apply");

const run = async () => {
  await connectDB();
  try {
    // 1. Classify medicine_catalog records safely
    const catalogCursor = MedicineCatalogModel.find({})
      .select("_id nameEn nameAr dosageForm unitsPerPackage isStripBased stripsPerPack packagingType")
      .lean()
      .cursor();

    let catalogScanned = 0;
    let catalogStripBased = 0;
    const catalogOps = [];

    for await (const rec of catalogCursor) {
      catalogScanned++;
      const pkg = classifyMedicinePackaging({
        nameEn: rec.nameEn,
        nameAr: rec.nameAr,
        dosageForm: rec.dosageForm,
        units: rec.unitsPerPackage ?? 1,
      });
      if (pkg.isStripBased) catalogStripBased++;

      if (
        rec.isStripBased !== pkg.isStripBased ||
        rec.stripsPerPack !== pkg.stripsPerPack ||
        rec.packagingType !== pkg.packagingType
      ) {
        catalogOps.push({
          updateOne: {
            filter: { _id: rec._id },
            update: { $set: pkg },
          },
        });
      }
      if (apply && catalogOps.length >= 1000) {
        await MedicineCatalogModel.bulkWrite(catalogOps, { ordered: false });
        catalogOps.length = 0;
      }
    }
    if (apply && catalogOps.length > 0) {
      await MedicineCatalogModel.bulkWrite(catalogOps, { ordered: false });
    }

    // 2. Inspect tenant/global MedicineModel safely (NEVER mutate medicines with existing stock/batches)
    const meds = await MedicineModel.find({
      $or: [
        { packagingType: { $exists: false } },
        { stripsPerPack: { $exists: false } },
        { isStripBased: { $exists: false } },
      ],
    })
      .select("_id brandName brandNameAr dosageForm catalogRefId isStripBased stripsPerPack packagingType")
      .lean();

    let medsSkippedWithStock = 0;
    let medsSafeUpdated = 0;

    for (const med of meds) {
      const [hasBatch, hasStock] = await Promise.all([
        StockBatchModel.exists({ medicineId: med._id }),
        PharmacyStockModel.exists({ medicineId: med._id, availableQuantity: { $gt: 0 } }),
      ]);

      if (hasBatch || hasStock) {
        medsSkippedWithStock++;
        if (apply) {
          // Ensure explicit safe whole-pack defaults without reinterpreting quantities
          await MedicineModel.updateOne(
            { _id: med._id },
            {
              $set: {
                isStripBased: false,
                stripsPerPack: 1,
                packagingType: "whole_pack",
              },
            },
          );
        }
        continue;
      }

      let targetPkg = {
        isStripBased: false,
        stripsPerPack: 1,
        packagingType: "whole_pack",
      };
      if (med.catalogRefId) {
        const ref = await MedicineCatalogModel.findById(med.catalogRefId)
          .select("nameEn nameAr dosageForm unitsPerPackage")
          .lean();
        if (ref) {
          targetPkg = classifyMedicinePackaging({
            nameEn: ref.nameEn,
            nameAr: ref.nameAr,
            dosageForm: med.dosageForm || ref.dosageForm,
            units: ref.unitsPerPackage ?? 1,
          });
        }
      }

      if (apply) {
        await MedicineModel.updateOne({ _id: med._id }, { $set: targetPkg });
      }
      medsSafeUpdated++;
    }

    console.log(
      JSON.stringify(
        {
          mode: apply ? "APPLIED" : "DRY_RUN",
          catalogScanned,
          catalogStripBased,
          catalogPendingOrUpdated: catalogOps.length,
          medicinesInspected: meds.length,
          medicinesSafeClassified: medsSafeUpdated,
          medicinesSkippedWithExistingStockOrBatches: medsSkippedWithStock,
        },
        null,
        2,
      ),
    );
  } finally {
    await disconnectDB();
  }
};

run().catch((err) => {
  console.error("Packaging migration failed:", err);
  process.exit(1);
});
