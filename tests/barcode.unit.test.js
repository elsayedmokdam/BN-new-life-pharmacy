import test from "node:test";
import assert from "node:assert/strict";
import {
  expandUpceToUpca,
  parseGs1Expiry,
  parseScannedBarcode,
  validateGtinChecksum,
} from "../src/modules/medicine/barcode.parser.js";

test("barcode parser: valid EAN-13 with Mod-10 checksum verification", () => {
  // 4006381333931 is a mathematically valid EAN-13 check digit
  const res = parseScannedBarcode("  4006381333931\r\n");
  assert.equal(res.format, "ean13");
  assert.equal(res.barcode, "4006381333931");
  assert.equal(res.gtin, "04006381333931");
  assert.equal(res.isValidChecksum, true);
  assert.equal(res.warnings.length, 0);
  assert.equal(res.errors.length, 0);
  assert.deepEqual(res.lookupCandidates, ["4006381333931", "04006381333931"]);
  assert.equal(res.batchNumber, null);
  assert.equal(res.expiryDate, null);
});

test("barcode parser: detects invalid EAN-13 check digit with warning", () => {
  const res = parseScannedBarcode("4006381333932");
  assert.equal(res.format, "ean13");
  assert.equal(res.isValidChecksum, false);
  assert.ok(res.warnings.some((w) => /check digit/i.test(w)));
});

test("barcode parser: valid EAN-8, UPC-A, UPC-E, ITF, Code-39, and Code-128", () => {
  const ean8 = parseScannedBarcode("96385074");
  assert.equal(ean8.format, "ean8");
  assert.equal(ean8.isValidChecksum, true);

  const upca = parseScannedBarcode("036000291452");
  assert.equal(upca.format, "upca");
  assert.equal(upca.isValidChecksum, true);
  assert.ok(upca.lookupCandidates.includes("00036000291452"));

  // Valid UPC-E: 04252614 -> expands to UPC-A 042100005264 (valid check digit 4)
  assert.equal(expandUpceToUpca("04252614"), "042100005264");
  assert.equal(validateGtinChecksum("042100005264"), true);
  const upce = parseScannedBarcode("04252614");
  assert.equal(upce.format, "upce");
  assert.equal(upce.isValidChecksum, true);
  assert.ok(upce.lookupCandidates.includes("042100005264"));

  const itf = parseScannedBarcode("]I11234567890");
  assert.equal(itf.format, "itf");
  assert.equal(itf.barcode, "1234567890");

  const code39 = parseScannedBarcode("MED-ABC-9988");
  assert.equal(code39.format, "code39");
  assert.equal(code39.barcode, "MED-ABC-9988");

  const code128 = parseScannedBarcode("Med_Batch_lowercase_01");
  assert.equal(code128.format, "code128");
  assert.equal(code128.barcode, "Med_Batch_lowercase_01");
});

test("barcode parser: parenthesized GS1 DataMatrix normalizes GTIN-14 -> EAN-13 and extracts all AIs", () => {
  const res = parseScannedBarcode(
    "(01)04006381333931(17)281231(10)LOT99A(21)SN12345",
    { now: new Date("2026-05-01T00:00:00Z") },
  );
  assert.equal(res.format, "gs1_datamatrix");
  assert.equal(res.isGs1, true);
  assert.equal(res.barcode, "4006381333931");
  assert.equal(res.gtin, "04006381333931");
  assert.equal(res.isValidChecksum, true);
  assert.equal(res.expiryDate, "2028-12-31");
  assert.equal(res.isExpired, false);
  assert.equal(res.batchNumber, "LOT99A");
  assert.equal(res.serialNumber, "SN12345");
  assert.equal(res.warnings.length, 0);
  assert.equal(res.errors.length, 0);
});

test("barcode parser: raw FNC1 GS1 DataMatrix with ]d2 prefix, GS separator, and leap-year day 00", () => {
  const res = parseScannedBarcode(
    "]d201040063813339311728020010B2026\x1d21SER777",
    { now: new Date("2026-05-01T00:00:00Z") },
  );
  assert.equal(res.format, "gs1_datamatrix");
  assert.equal(res.barcode, "4006381333931");
  assert.equal(res.gtin, "04006381333931");
  assert.equal(res.expiryDate, "2028-02-29");
  assert.equal(res.batchNumber, "B2026");
  assert.equal(res.serialNumber, "SER777");
});

test("barcode parser: GS1 missing optional fields remain null (never invented)", () => {
  const res = parseScannedBarcode("(01)04006381333931");
  assert.equal(res.isGs1, true);
  assert.equal(res.barcode, "4006381333931");
  assert.equal(res.batchNumber, null);
  assert.equal(res.expiryDate, null);
  assert.equal(res.serialNumber, null);
});

test("barcode parser: rejects invalid GS1 expiry dates and flags expired dates", () => {
  const badMonth = parseGs1Expiry("271301");
  assert.equal(badMonth.date, null);
  assert.ok(badMonth.error);

  const badDay = parseGs1Expiry("270230");
  assert.equal(badDay.date, null);
  assert.ok(badDay.error);

  const invalidInScan = parseScannedBarcode("(01)04006381333931(17)271345");
  assert.equal(invalidInScan.expiryDate, null);
  assert.ok(invalidInScan.errors.length > 0);

  const expiredScan = parseScannedBarcode("(01)04006381333931(17)240115", {
    now: new Date("2026-05-01T00:00:00Z"),
  });
  assert.equal(expiredScan.expiryDate, "2024-01-15");
  assert.equal(expiredScan.isExpired, true);
  assert.ok(expiredScan.warnings.some((w) => /expired|passed/i.test(w)));
});

test("barcode parser: invalid GS1 GTIN checksum emits warning without crashing", () => {
  const res = parseScannedBarcode("(01)04006381333939(10)LOT1");
  assert.equal(res.isValidChecksum, false);
  assert.ok(res.warnings.some((w) => /check digit/i.test(w)));
  assert.equal(res.batchNumber, "LOT1");
});
