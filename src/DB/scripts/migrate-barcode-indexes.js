/**
 * Idempotent MongoDB migration script for `medicine_barcodes` indexes & defaults.
 *
 * Usage:
 *   node ./src/DB/scripts/migrate-barcode-indexes.js
 *
 * Safe to run multiple times:
 * 1. Backfills `isActive: true`, `conversionFactor: 1`, `isVerified: true` on legacy docs.
 * 2. Replaces legacy non-partial `{ ownerId: 1, barcode: 1 }` unique index with the new
 *    partial unique index (`partialFilterExpression: { isActive: true }`) so soft-deactivated
 *    barcodes can be safely reassigned.
 */
import { connectDB, disconnectDB } from "../connection.db.js";
import { MedicineBarcodeModel } from "../models/index.js";

const run = async () => {
  await connectDB();
  const col = MedicineBarcodeModel.collection;

  const backfill = await col.updateMany(
    { isActive: { $exists: false } },
    {
      $set: {
        isActive: true,
        isVerified: true,
        conversionFactor: 1,
        barcodeType: "package",
        source: "manual",
      },
    },
  );
  console.log(
    `Backfilled ${backfill.modifiedCount} legacy medicine_barcodes documents.`,
  );

  const indexes = await col.indexes();
  const legacyUnique = indexes.find(
    (idx) =>
      idx.name === "ownerId_1_barcode_1" &&
      idx.unique === true &&
      !idx.partialFilterExpression,
  );
  if (legacyUnique) {
    await col.dropIndex("ownerId_1_barcode_1");
    console.log("Dropped legacy non-partial unique index ownerId_1_barcode_1.");
  }

  await MedicineBarcodeModel.syncIndexes();
  console.log("Synced medicine_barcodes indexes successfully.");
  await disconnectDB();
};

run().catch((err) => {
  console.error("Barcode index migration failed:", err);
  process.exit(1);
});
