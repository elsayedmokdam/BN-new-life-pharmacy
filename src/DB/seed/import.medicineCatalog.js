/**
 * Idempotent CLI importer for `eg_drugs.json` -> centralized `medicine_catalog` collection.
 * NEVER creates tenant medicines or touches pharmacy inventory/batches.
 *
 * Usage:
 *   node src/DB/seed/import.medicineCatalog.js [path/to/eg_drugs.json] [--dry-run]
 */
import fs from "node:fs";
import path from "node:path";
import { connectDB, disconnectDB } from "../connection.db.js";
import { importReferenceCatalogDataset } from "../../modules/catalog/catalog.service.js";
import { MedicineCatalogModel } from "../models/index.js";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const fileArg = args.find((a) => !a.startsWith("--"));
const jsonPath = path.resolve(fileArg || "D:/Desktop/eg_drugs.json");

const run = async () => {
  if (!fs.existsSync(jsonPath)) {
    console.error(`Dataset file not found: ${jsonPath}`);
    process.exit(1);
  }

  console.log(`Reading Egyptian medicine dataset from: ${jsonPath}`);
  const raw = fs.readFileSync(jsonPath, "utf8");
  const records = JSON.parse(raw);

  if (dryRun) {
    const report = await importReferenceCatalogDataset({
      records,
      source: "eg_drugs_json",
      dryRun: true,
    });
    console.log("Dry-run Medicine Catalog Import Report:");
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  await connectDB();
  try {
    await MedicineCatalogModel.syncIndexes();
    const report = await importReferenceCatalogDataset({
      records,
      source: "eg_drugs_json",
      dryRun: false,
    });
    console.log("Medicine Catalog Import Completed:");
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await disconnectDB();
  }
};

run().catch((err) => {
  console.error("Import failed:", err);
  process.exit(1);
});
