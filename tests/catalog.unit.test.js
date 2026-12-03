import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import {
  canOverwriteExistingMedicine,
  normalizeImportRow,
  parseCatalogImportBuffer,
  parseCsvRows,
} from "../src/modules/medicine/catalog.importer.js";
import {
  MedicineDataSourceEnum,
  MedicineVerificationStatusEnum,
} from "../src/common/enum/index.js";

test("catalog importer: parses UTF-8 CSV with Arabic commercial names and quoted fields", () => {
  const csv = [
    "brandName,brandNameAr,activeIngredient,concentration,dosageForm,packageSize,barcode,sellingPrice,registrationNumber",
    '"Panadol Extra","بانادول إكسترا","Paracetamol + Caffeine","500mg/65mg","Tablets","24 tablets","4006381333931","55.50","EDA-10023"',
  ].join("\n");

  const rows = parseCsvRows(csv);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].brandName, "Panadol Extra");
  assert.equal(rows[0].brandNameAr, "بانادول إكسترا");
  assert.equal(rows[0].registrationNumber, "EDA-10023");

  const norm = normalizeImportRow(rows[0], 1, {
    dataSource: MedicineDataSourceEnum.IMPORTED_UNVERIFIED,
  });
  assert.equal(norm.valid, true);
  assert.equal(norm.record.defaultSellingPriceMinor, 5550);
  assert.equal(norm.record.barcode, "4006381333931");
  assert.equal(
    norm.record.verificationStatus,
    MedicineVerificationStatusEnum.UNVERIFIED,
  );
});

test("catalog importer: parses Excel (.xlsx) workbook buffer cleanly", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Medicines");
  ws.addRow(["brandName", "brandNameAr", "barcode", "packageSize", "sellingPrice"]);
  ws.addRow(["Augmentin 1g", "أوجمنتين 1 جم", "6221010123456", "14 tablets", "125"]);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());

  const rows = await parseCatalogImportBuffer({
    buffer: buf,
    fileName: "egypt-drugs.xlsx",
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].brandName, "Augmentin 1g");
  assert.equal(rows[0].brandNameAr, "أوجمنتين 1 جم");
  assert.equal(rows[0].packageSize, "14 tablets");
});

test("catalog importer: parses JSON array and normalizes GS1 barcodes", async () => {
  const jsonBuf = Buffer.from(
    JSON.stringify([
      {
        brandName: "Cataflam 50mg",
        brandNameAr: "كتافلام 50 مجم",
        barcode: "(01)04006381333931(17)281231(10)LOT1",
        alternativeNames: "Diclofenac Potassium;كتافلام",
      },
    ]),
  );
  const rows = await parseCatalogImportBuffer({
    buffer: jsonBuf,
    fileName: "catalog.json",
  });
  const norm = normalizeImportRow(rows[0], 1, {
    dataSource: MedicineDataSourceEnum.EDA_OFFICIAL,
  });
  assert.equal(norm.valid, true);
  assert.equal(norm.record.barcode, "4006381333931");
  assert.deepEqual(norm.record.alternativeNames, [
    "Diclofenac Potassium",
    "كتافلام",
  ]);
  assert.equal(
    norm.record.verificationStatus,
    MedicineVerificationStatusEnum.VERIFIED,
  );
});

test("catalog importer: NEVER overwrites verified local/official records with unverified imported data", () => {
  const verifiedLocal = {
    verificationStatus: MedicineVerificationStatusEnum.VERIFIED,
    dataSource: MedicineDataSourceEnum.VERIFIED_LOCAL,
  };
  assert.equal(
    canOverwriteExistingMedicine(
      verifiedLocal,
      MedicineDataSourceEnum.IMPORTED_UNVERIFIED,
    ),
    false,
  );
  assert.equal(
    canOverwriteExistingMedicine(
      verifiedLocal,
      MedicineDataSourceEnum.EXTERNAL_SUGGESTION,
    ),
    false,
  );
  assert.equal(
    canOverwriteExistingMedicine(
      verifiedLocal,
      MedicineDataSourceEnum.EDA_OFFICIAL,
    ),
    true,
  );

  const unverified = {
    verificationStatus: MedicineVerificationStatusEnum.UNVERIFIED,
    dataSource: MedicineDataSourceEnum.IMPORTED_UNVERIFIED,
  };
  assert.equal(
    canOverwriteExistingMedicine(
      unverified,
      MedicineDataSourceEnum.IMPORTED_UNVERIFIED,
    ),
    true,
  );
});
