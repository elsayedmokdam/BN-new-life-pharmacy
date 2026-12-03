import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMultiFieldTextClause,
  buildMultilingualRegex,
  normalizeSearchTerm,
} from "../src/common/utils/textSearch.util.js";
import { lookupMedicineSchema } from "../src/schema/medicine/medicine.schema.js";
import { searchReturnableSalesSchema } from "../src/schema/sale/sale.schema.js";
import { serializeSale } from "../src/modules/sale/sale.serializer.js";
import { buildReturnableMatches } from "../src/modules/sale/sale.service.js";
import { RoleEnum } from "../src/common/enum/index.js";

const MED_A = "64b64c4f5f1b2c0012345601";
const MED_B = "64b64c4f5f1b2c0012345602";
const BRANCH_ID = "64b64c4f5f1b2c0012345610";

test("textSearch: normalizes Arabic letter variants, diacritics, and escapes regex metacharacters", () => {
  assert.equal(normalizeSearchTerm("  أُوجْمِنْتِين   1 جم  "), "أوجمنتين 1 جم");

  const rxAr1 = buildMultilingualRegex("اوجمنتين");
  assert.ok(rxAr1.test("أوجمنتين 1 جم"));
  assert.ok(rxAr1.test("إوجمنتين"));

  const rxAr2 = buildMultilingualRegex("كبسوله");
  assert.ok(rxAr2.test("كبسولة"));
  assert.ok(rxAr2.test("كبسوله"));

  const rxAr3 = buildMultilingualRegex("سيبروفلوكساسين مرهم شرجى");
  assert.ok(rxAr3.test("سيبروفلوكساسين مرهم شرجي"));

  // Metacharacter safety
  const rxSafe = buildMultilingualRegex("Amox (500)+ [tab]");
  assert.ok(rxSafe.test("Amox (500)+ [tab] box"));
  assert.equal(rxSafe.test("Amox 500 tab"), false);
});

test("textSearch: multi-token clause matches across brandName, brandNameAr, activeIngredient, and concentration", () => {
  const clause = buildMultiFieldTextClause("Panadol 500", [
    "brandName",
    "brandNameAr",
    "concentration",
  ]);
  assert.ok(Array.isArray(clause.$and));
  assert.equal(clause.$and.length, 2);
  assert.ok(clause.$and[0].$or.some((c) => c.brandName?.test("Panadol Extra")));
  assert.ok(clause.$and[1].$or.some((c) => c.concentration?.test("500mg")));
});

test("lookupMedicineSchema accepts includeArchived flag for historical return lookups", () => {
  const schema = lookupMedicineSchema("en");
  const okTrue = schema.safeParse({
    query: { q: "بانادول", includeArchived: "true", limit: "12" },
    headers: {},
  });
  assert.equal(okTrue.success, true);

  const okFalse = schema.safeParse({
    query: { q: "Panadol", includeArchived: "false" },
    headers: {},
  });
  assert.equal(okFalse.success, true);

  const bad = schema.safeParse({
    query: { q: "Panadol", includeArchived: "yes" },
    headers: {},
  });
  assert.equal(bad.success, false);
});

test("searchReturnableSalesSchema accepts medicineId, medicineName, customerPhone, barcode, invoiceNumber, and date range", () => {
  const schema = searchReturnableSalesSchema("en");
  const valid = schema.safeParse({
    query: {
      medicineId: MED_A,
      medicineName: "بانادول إكسترا",
      customerPhone: "01012345678",
      barcode: "6221234567890",
      invoiceNumber: "INV-00012",
      branchId: BRANCH_ID,
      from: "2026-01-01",
      to: "2026-12-31",
      limit: "25",
    },
    headers: {},
  });
  assert.equal(valid.success, true, JSON.stringify(valid.error?.issues));

  const badMedId = schema.safeParse({
    query: { medicineId: "not-an-object-id" },
    headers: {},
  });
  assert.equal(badMedId.success, false);
});

test("serializeSale + buildReturnableMatches: retrieves eligible invoices by medicineId, handles legacy unique barcodes, excludes fully returned items", () => {
  const sale1 = serializeSale(
    {
      _id: "64b64c4f5f1b2c0012345701",
      invoiceNumber: "INV-000101",
      branchId: { _id: BRANCH_ID, name: "Main" },
      cashierId: { _id: "64b64c4f5f1b2c0012345799", fullName: "Cashier 1" },
      customerSnapshot: {
        name: "Ahmed Ali",
        customerType: "individual",
        phone: "01011112222",
      },
      paymentMethod: "cash",
      subtotalMinor: 10000,
      discountMinor: 0,
      totalMinor: 10000,
      cashReceivedMinor: 10000,
      changeReturnedMinor: 0,
      status: "partially_returned",
      soldAt: new Date("2026-12-01T10:00:00Z"),
    },
    [
      {
        _id: "64b64c4f5f1b2c0012345801",
        medicineId: { _id: MED_A, brandName: "Panadol Extra", barcode: "6220001112223" },
        medicineNameSnapshot: "Panadol Extra",
        scannedBarcode: null, // manual POS selection — no scannedBarcode stored!
        quantity: 6,
        returnedQuantity: 2,
        saleUnit: "strip",
        saleQuantity: 6,
        stripsPerPackSnapshot: 3,
        unitSellingPriceMinor: 1000,
        saleUnitPriceMinor: 1000,
        discountMinor: 0,
        lineTotalMinor: 6000,
      },
      {
        _id: "64b64c4f5f1b2c0012345802",
        medicineId: { _id: MED_B, brandName: "Augmentin 1g", barcode: "6220009998887" },
        medicineNameSnapshot: "Augmentin 1g",
        scannedBarcode: "6220009998887",
        quantity: 2,
        returnedQuantity: 0,
        unitSellingPriceMinor: 2000,
        discountMinor: 0,
        lineTotalMinor: 4000,
      },
    ],
    RoleEnum.STAFF,
  );

  // Fully returned item on invoice 2 should be excluded
  const sale2FullyReturnedItem = serializeSale(
    {
      _id: "64b64c4f5f1b2c0012345702",
      invoiceNumber: "INV-000102",
      branchId: { _id: BRANCH_ID, name: "Main" },
      paymentMethod: "cash",
      subtotalMinor: 5000,
      discountMinor: 0,
      totalMinor: 5000,
      cashReceivedMinor: 5000,
      changeReturnedMinor: 0,
      status: "partially_returned",
      soldAt: new Date("2026-12-02T10:00:00Z"),
    },
    [
      {
        _id: "64b64c4f5f1b2c0012345803",
        medicineId: { _id: MED_A, brandName: "Panadol Extra" },
        medicineNameSnapshot: "Panadol Extra",
        quantity: 3,
        returnedQuantity: 3, // 0 remaining!
        unitSellingPriceMinor: 1000,
        discountMinor: 0,
        lineTotalMinor: 3000,
      },
      {
        _id: "64b64c4f5f1b2c0012345804",
        medicineId: { _id: MED_B, brandName: "Augmentin 1g" },
        medicineNameSnapshot: "Augmentin 1g",
        quantity: 1,
        returnedQuantity: 0,
        unitSellingPriceMinor: 2000,
        discountMinor: 0,
        lineTotalMinor: 2000,
      },
    ],
    RoleEnum.STAFF,
  );

  // Legacy invoice 3 where scannedBarcode uniquely belongs to MED_A
  const sale3LegacyBarcode = serializeSale(
    {
      _id: "64b64c4f5f1b2c0012345703",
      invoiceNumber: "INV-000103",
      branchId: { _id: BRANCH_ID, name: "Main" },
      paymentMethod: "visa",
      subtotalMinor: 3000,
      discountMinor: 0,
      totalMinor: 3000,
      cashReceivedMinor: 0,
      changeReturnedMinor: 0,
      status: "completed",
      soldAt: new Date("2026-11-15T10:00:00Z"),
    },
    [
      {
        _id: "64b64c4f5f1b2c0012345805",
        medicineId: "64b64c4f5f1b2c0012345699",
        medicineNameSnapshot: "Panadol Extra (Legacy)",
        scannedBarcode: "6220001112223",
        quantity: 2,
        returnedQuantity: 0,
        unitSellingPriceMinor: 1500,
        discountMinor: 0,
        lineTotalMinor: 3000,
      },
    ],
    RoleEnum.STAFF,
  );

  const matches = buildReturnableMatches(
    [sale1, sale2FullyReturnedItem, sale3LegacyBarcode],
    {
      hasItemFilter: true,
      matchedMedicineIdSet: new Set([MED_A]),
      legacyUniqueBarcodes: new Set(["6220001112223"]),
    },
  );

  assert.equal(matches.length, 2);
  assert.equal(matches[0].invoice.invoiceNumber, "INV-000101");
  assert.equal(matches[0].matchedItems.length, 1);
  assert.equal(matches[0].matchedItems[0].remainingReturnable, 4);
  assert.equal(matches[0].matchedItems[0].saleUnit, "strip");
  assert.equal(matches[0].matchedItems[0].stripsPerPackSnapshot, 3);

  // Invoice 2 excluded because MED_A has 0 remainingReturnable
  assert.equal(matches[1].invoice.invoiceNumber, "INV-000103");
  assert.equal(matches[1].matchedItems[0].remainingReturnable, 2);
});
