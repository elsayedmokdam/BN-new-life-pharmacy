import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeCatalogReadRecord,
  repairArabicMojibake,
} from "../src/modules/catalog/catalog.parser.js";

test("normalizeCatalogReadRecord maps raw production eg_drugs.json document to canonical ReferenceCatalogEntry fields", () => {
  const rawProdDoc = {
    _id: "67a100000000000000000001",
    id: 4012,
    slug: "nercefaxon-1-gm-iv-vial",
    name: "nercefaxon 1 gm i.v. vial",
    arabic: "نيرسيفاكسون 1 جم فيال",
    active: "ceftriaxone",
    company: "badr pharma",
    price: "56",
    oldprice: "26.5",
    units: "1",
    barcode: "6222018600025",
    description: "antibiotic.cephalosporin.third-generation",
    uses: "مضاد حيوي واسع المجال لعلاج الالتهابات البكتيرية",
    barcode_valid: "1",
  };

  const normalized = normalizeCatalogReadRecord(rawProdDoc);
  assert.equal(normalized.nameEn, "nercefaxon 1 gm i.v. vial");
  assert.equal(normalized.nameAr, "نيرسيفاكسون 1 جم فيال");
  assert.equal(normalized.activeIngredient, "ceftriaxone");
  assert.equal(normalized.manufacturer, "badr pharma");
  assert.equal(normalized.dosageForm, "Vial");
  assert.equal(normalized.strength, "1 gm");
  assert.equal(normalized.category, "antibiotic.cephalosporin.third-generation");
  assert.equal(
    normalized.usesAr,
    "مضاد حيوي واسع المجال لعلاج الالتهابات البكتيرية",
  );
  assert.equal(normalized.referencePriceMinor, 5600);
  assert.equal(normalized.oldReferencePriceMinor, 2650);
  assert.equal(normalized.barcode, "6222018600025");
  assert.deepEqual(normalized.barcodes, ["6222018600025"]);
  assert.equal(normalized.barcodeValidSource, true);
  assert.equal(normalized.sourceId, 4012);
  assert.equal(normalized.sourceSlug, "nercefaxon-1-gm-iv-vial");
});

test("normalizeCatalogReadRecord preserves already-normalized records and handles missing optional fields safely", () => {
  const canonical = {
    _id: "67a100000000000000000002",
    source: "eg_drugs_json",
    sourceId: 10,
    nameEn: "Panadol Extra 500mg Tablets",
    nameAr: "بانادول إكسترا",
    activeIngredient: "Paracetamol + Caffeine",
    manufacturer: "GSK",
    dosageForm: "Tablet",
    strength: "500mg",
    category: "Analgesic",
    usesAr: "مسكن للألم وخافض للحرارة",
    referencePriceMinor: 5500,
    barcode: "6221010123456",
    barcodes: ["6221010123456", "06221010123456"],
  };
  assert.equal(normalizeCatalogReadRecord(canonical), canonical);

  const minimal = normalizeCatalogReadRecord({
    _id: "67a100000000000000000003",
    barcode: "0012345678905",
  });
  assert.equal(minimal.barcode, "0012345678905");
  assert.equal(minimal.nameEn, "");
  assert.equal(minimal.referencePriceMinor, 0);
  assert.deepEqual(minimal.barcodes, ["0012345678905"]);
});

test("repairArabicMojibake fixes UTF-8-as-Latin-1 Arabic text without altering valid UTF-8 text", () => {
  const originalAr = "سيفترياكسون 1 جم مضاد حيوي";
  const mojibake = Buffer.from(originalAr, "utf8").toString("latin1");
  assert.notEqual(mojibake, originalAr);

  assert.equal(repairArabicMojibake(mojibake), originalAr);
  assert.equal(repairArabicMojibake(originalAr), originalAr);
  assert.equal(repairArabicMojibake("nercefaxon 1 gm i.v. vial"), "nercefaxon 1 gm i.v. vial");
});
