import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDosageFormFilterRegex,
  classifyLegacyTubeRecord,
  normalizeDosageForm,
} from "../src/modules/medicine/dosageForm.util.js";
import { classifyMedicinePackaging } from "../src/modules/medicine/packaging.util.js";
import {
  buildBarcodePrefixCandidates,
  rankAndDeduplicateBarcodeResults,
} from "../src/modules/medicine/barcodeSearch.service.js";
import { parseEgDrugsRecords } from "../src/modules/catalog/catalog.parser.js";
import {
  createCustomerSchema,
  listCustomersSchema,
  updateCustomerSchema,
} from "../src/schema/customer/customer.schema.js";
import {
  createMedicineSchema,
  searchBarcodeSchema,
} from "../src/schema/medicine/medicine.schema.js";
import { createSaleSchema } from "../src/schema/sale/sale.schema.js";
import { buildSalesInvoicePdf } from "../src/modules/sale/invoice.pdf.js";

const ID = "64b64c4f5f1b2c0012345678";

test("dosage forms: Cream, Ointment, and Suppository are distinct canonical types; standalone Tube is rejected on new writes", () => {
  assert.equal(normalizeDosageForm("Cream", { rejectTube: true }), "Cream");
  assert.equal(normalizeDosageForm("كريم", { rejectTube: true }), "Cream");
  assert.equal(normalizeDosageForm("Ointment", { rejectTube: true }), "Ointment");
  assert.equal(normalizeDosageForm("مرهم", { rejectTube: true }), "Ointment");
  assert.equal(normalizeDosageForm("Suppository", { rejectTube: true }), "Suppository");
  assert.equal(normalizeDosageForm("Suppositories", { rejectTube: true }), "Suppository");
  assert.equal(normalizeDosageForm("لبوس", { rejectTube: true }), "Suppository");
  assert.equal(normalizeDosageForm("Tablets", { rejectTube: true }), "Tablet");
  assert.equal(normalizeDosageForm("Capsules", { rejectTube: true }), "Capsule");

  assert.throws(
    () => normalizeDosageForm("Tube", { rejectTube: true }),
    /no longer a standalone dosage form/i,
  );
  assert.throws(
    () => normalizeDosageForm("أنبوب", { rejectTube: true }),
    /no longer a standalone dosage form/i,
  );

  // Packaging classifier separates Cream, Ointment, and Suppository cleanly
  assert.equal(
    classifyMedicinePackaging({ nameEn: "Fucidin 2% cream 30g", dosageForm: "Cream" })
      .packagingType,
    "cream",
  );
  assert.equal(
    classifyMedicinePackaging({ nameEn: "Fucidin 2% ointment 30g", dosageForm: "Ointment" })
      .packagingType,
    "ointment",
  );
  assert.equal(
    classifyMedicinePackaging({ nameEn: "Voltaren 100mg supp", dosageForm: "Suppository" })
      .packagingType,
    "suppository",
  );
});

test("legacy Tube migration classifies clear Cream/Ointment/Gel and flags ambiguous Tube without data loss", () => {
  const clearCream = classifyLegacyTubeRecord({
    dosageForm: "Tube",
    brandName: "Betaderm 0.1% Cream 15g",
    brandNameAr: "بيتاديرم كريم",
    packagingType: "tube",
  });
  assert.equal(clearCream.classified, true);
  assert.equal(clearCream.dosageForm, "Cream");
  assert.equal(clearCream.packagingType, "cream");
  assert.equal(clearCream.dosageFormReviewRequired, false);

  const clearOintment = classifyLegacyTubeRecord({
    dosageForm: "Tube",
    brandName: "Mebo Ointment 30g",
    brandNameAr: "ميبو مرهم",
    packagingType: "tube",
  });
  assert.equal(clearOintment.classified, true);
  assert.equal(clearOintment.dosageForm, "Ointment");
  assert.equal(clearOintment.packagingType, "ointment");
  assert.equal(clearOintment.dosageFormReviewRequired, false);

  const ambiguous = classifyLegacyTubeRecord({
    dosageForm: "Tube",
    brandName: "Generic Topical 20g",
    brandNameAr: "دهان موضعي",
    packagingType: "tube",
  });
  assert.equal(ambiguous.classified, false);
  assert.equal(ambiguous.dosageFormReviewRequired, true);
  assert.equal(ambiguous.legacyDosageForm, "Tube");
  assert.equal(ambiguous.dosageForm, "Other");
  assert.equal(ambiguous.packagingType, "other");
});

test("dosage form filter regex matches canonical singular and legacy plural values", () => {
  const tabRx = buildDosageFormFilterRegex("Tablet");
  assert.ok(tabRx.test("Tablet"));
  assert.ok(tabRx.test("Tablets"));
  assert.ok(!tabRx.test("Capsule"));

  const suppRx = buildDosageFormFilterRegex("Suppository");
  assert.ok(suppRx.test("Suppository"));
  assert.ok(suppRx.test("Suppositories"));

  const { docs } = parseEgDrugsRecords([
    { id: "1", name: "Fucidin Cream 30g", arabic: "فيوسيدين كريم", units: "1", price: "60" },
    { id: "2", name: "Mebo Ointment 30g", arabic: "ميبو مرهم", units: "1", price: "95" },
    { id: "3", name: "Dolphin 25mg 5 supp", arabic: "دولفين لبوس", units: "1", price: "30" },
  ]);
  assert.equal(docs[0].dosageForm, "Cream");
  assert.equal(docs[0].packagingType, "cream");
  assert.equal(docs[1].dosageForm, "Ointment");
  assert.equal(docs[1].packagingType, "ointment");
  assert.equal(docs[2].dosageForm, "Suppository");
  assert.equal(docs[2].packagingType, "suppository");

  // Medicine schema rejects "tube" packagingType on new writes
  const badTubePkg = createMedicineSchema(0).safeParse({
    body: { brandName: "Test Cream", packagingType: "tube" },
    headers: {},
  });
  assert.equal(badTubePkg.success, false);
});

test("customer classification: individual default, institution accepted, invalid rejected, sales snapshot supported", () => {
  const defaultIndividual = createCustomerSchema(0).safeParse({
    body: { phone: "+201001234567" },
    headers: {},
  });
  assert.equal(defaultIndividual.success, true);
  assert.equal(defaultIndividual.data.body.customerType, "individual");

  const institution = createCustomerSchema(0).safeParse({
    body: {
      phone: "+201009998877",
      name: "Al-Salam Clinic",
      customerType: "institution",
    },
    headers: {},
  });
  assert.equal(institution.success, true);
  assert.equal(institution.data.body.customerType, "institution");

  const invalidType = createCustomerSchema(0).safeParse({
    body: { phone: "+201009998877", customerType: "vip_gold" },
    headers: {},
  });
  assert.equal(invalidType.success, false);

  const editType = updateCustomerSchema(0).safeParse({
    params: { id: ID },
    body: { customerType: "institution" },
    headers: {},
  });
  assert.equal(editType.success, true);

  const filterList = listCustomersSchema().safeParse({
    query: { customerType: "institution" },
    headers: {},
  });
  assert.equal(filterList.success, true);

  const saleInlineCust = createSaleSchema(0).safeParse({
    body: {
      branchId: ID,
      customer: {
        phone: "+201009998877",
        name: "Dar Al Fouad Hospital",
        customerType: "institution",
      },
      items: [{ medicineId: ID, quantity: 1 }],
      payments: [{ paymentMethod: "cash", amountMinor: 5000 }],
    },
    headers: {},
  });
  assert.equal(saleInlineCust.success, true);
});

test("partial barcode search: prefix normalization, anchored regexes, exact-first ranking, deduplication & duplicate catalog preservation", () => {
  const short2 = buildBarcodePrefixCandidates("62");
  assert.equal(short2.prefixRegexes.length, 0);

  const p4 = buildBarcodePrefixCandidates("6223");
  assert.equal(p4.normalized, "6223");
  assert.ok(p4.prefixCandidates.includes("6223"));
  assert.ok(p4.prefixCandidates.includes("06223"));
  assert.ok(p4.prefixRegexes.every((rx) => rx.source.startsWith("^")));
  assert.ok(p4.prefixRegexes.some((rx) => rx.test("6223001234567")));
  assert.ok(!p4.prefixRegexes.some((rx) => rx.test("9996223001234")));

  const p6 = buildBarcodePrefixCandidates("622300");
  assert.ok(p6.prefixRegexes.some((rx) => rx.test("6223001234567")));
  assert.ok(p6.prefixRegexes.some((rx) => rx.test("6223009876543")));

  const ranked = rankAndDeduplicateBarcodeResults({
    normalizedPrefix: "622300",
    exactCandidates: ["622300"],
    tenantItems: [
      // Same medicine matched by two alt barcodes -> must deduplicate into one row preserving matchedBarcodes!
      {
        source: "pharmacy",
        medicineId: "med-1",
        brandName: "Medicine A",
        matchedBarcode: "6223001234567",
      },
      {
        source: "pharmacy",
        medicineId: "med-1",
        brandName: "Medicine A",
        matchedBarcode: "6223001234599",
      },
      {
        source: "pharmacy",
        medicineId: "med-2",
        brandName: "Exact Code Med",
        matchedBarcode: "622300",
      },
    ],
    catalogItems: [
      // Two distinct catalog items sharing duplicate barcode -> BOTH must be preserved!
      {
        source: "catalog",
        medicineId: null,
        catalogRefId: "cat-1",
        brandName: "Catalog Duplicate 1",
        matchedBarcode: "6223004567890",
        hasDuplicateBarcode: true,
      },
      {
        source: "catalog",
        medicineId: null,
        catalogRefId: "cat-2",
        brandName: "Catalog Duplicate 2",
        matchedBarcode: "6223004567890",
        hasDuplicateBarcode: true,
      },
    ],
    limit: 10,
  });

  // Exact match ranks #1
  assert.equal(ranked.exactCount, 1);
  assert.equal(ranked.results[0].medicineId, "med-2");
  assert.equal(ranked.results[0].matchType, "exact");

  // Deduplicated tenant medicine keeps both matched barcodes
  const med1 = ranked.results.find((r) => r.medicineId === "med-1");
  assert.ok(med1);
  assert.deepEqual(med1.matchedBarcodes, ["6223001234567", "6223001234599"]);

  // Both duplicate catalog candidates preserved
  const catHits = ranked.results.filter((r) => r.source === "catalog");
  assert.equal(catHits.length, 2);

  // Search schema validates bounds
  assert.equal(
    searchBarcodeSchema(0).safeParse({ query: { q: "622300", limit: "12" }, headers: {} })
      .success,
    true,
  );
  assert.equal(
    searchBarcodeSchema(0).safeParse({ query: { q: "622300", limit: "50" }, headers: {} })
      .success,
    false,
  );
});

test("sales invoice PDF renders institution customer type and strip sale unit cleanly", async () => {
  const buf = await buildSalesInvoicePdf(
    {
      invoiceNumber: "INV-2026-0099",
      soldAt: new Date().toISOString(),
      subtotalMinor: 3000,
      discountMinor: 0,
      totalMinor: 3000,
      paymentMethod: "cash",
      customer: {
        name: "Nile Hospital",
        phone: "+201009998877",
        customerType: "institution",
      },
      items: [
        {
          medicineName: "Panadol Extra",
          quantity: 1,
          saleUnit: "strip",
          saleQuantity: 1,
          stripsPerPackSnapshot: 3,
          saleUnitPriceMinor: 3000,
          lineTotalMinor: 3000,
        },
      ],
    },
    { businessName: "Newlife Pharmacy", currency: "EGP" },
    { lang: "ar", format: "a4" },
  );
  assert.ok(Buffer.isBuffer(buf));
  assert.equal(buf.subarray(0, 4).toString("ascii"), "%PDF");
});
