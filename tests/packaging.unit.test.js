import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyMedicinePackaging,
  decomposeStockUnits,
  normalizePackagingInput,
  resolveEffectiveStripPriceMinor,
  resolveSaleItemUnitsAndPricing,
} from "../src/modules/medicine/packaging.util.js";
import {
  computePurchaseLine,
  computeReturnLineRefund,
  computeWeightedAverageCost,
} from "../src/modules/accounting/costing.calc.js";
import { parseEgDrugsRecords } from "../src/modules/catalog/catalog.parser.js";
import {
  confirmLinkMedicineSchema,
  searchCatalogSchema,
} from "../src/schema/catalog/catalog.schema.js";
import {
  createReturnSchema,
  createSaleSchema,
} from "../src/schema/sale/sale.schema.js";
import { createMedicineSchema } from "../src/schema/medicine/medicine.schema.js";

const ID = "64b64c4f5f1b2c0012345678";

test("packaging classifier: tablets/capsules with units>=2 are strip-based; creams/syrups/ampoules/vials stay non-strip (stripsPerPack=1)", () => {
  const medA = classifyMedicinePackaging({
    nameEn: "Abilia 15mg 30 f.c.tabs",
    dosageForm: "Tablets",
    units: 3,
  });
  assert.deepEqual(medA, {
    isStripBased: true,
    stripsPerPack: 3,
    packagingType: "strip_pack",
  });

  const medB = classifyMedicinePackaging({
    nameEn: "Amoxil 500mg 20 capsules",
    dosageForm: "Capsules",
    units: 2,
  });
  assert.deepEqual(medB, {
    isStripBased: true,
    stripsPerPack: 2,
    packagingType: "strip_pack",
  });

  // Real noisy eg_drugs.json records MUST stay non-strip!
  const noisyCream = classifyMedicinePackaging({
    nameEn: "hydrocort 0.1% topical cream 20 gm",
    dosageForm: "Cream",
    units: 19,
  });
  assert.equal(noisyCream.isStripBased, false);
  assert.equal(noisyCream.stripsPerPack, 1);
  assert.equal(noisyCream.packagingType, "cream");

  const noisySyrup = classifyMedicinePackaging({
    nameEn: "almyra-spg 200 ceip/unit syrup 100 ml",
    dosageForm: "Syrup",
    units: 2,
  });
  assert.equal(noisySyrup.isStripBased, false);
  assert.equal(noisySyrup.stripsPerPack, 1);
  assert.equal(noisySyrup.packagingType, "bottle");

  const ampoule = classifyMedicinePackaging({
    nameEn: "dansetron 4mg /2 ml 5 amp",
    dosageForm: "Ampoules",
    units: 5,
  });
  assert.equal(ampoule.isStripBased, false);
  assert.equal(ampoule.stripsPerPack, 1);
  assert.equal(ampoule.packagingType, "ampoule");
});

test("normalizePackagingInput enforces stripsPerPack=1 for non-strip and >=2 for strip-based", () => {
  const nonStrip = normalizePackagingInput({ isStripBased: false, stripsPerPack: 3 });
  assert.equal(nonStrip.isStripBased, false);
  assert.equal(nonStrip.stripsPerPack, 1);

  assert.throws(
    () => normalizePackagingInput({ isStripBased: true, stripsPerPack: 1 }),
    /at least 2 strips/i,
  );
});

test("purchase conversion: 10 packs × 3 strips = 30 strips without multiplying invoice total", () => {
  // 10 packs @ 60.00 EGP/pack (6000 minor), 3 strips/pack
  const line = computePurchaseLine({
    quantity: 10,
    bonusQuantity: 0,
    unitPurchasePriceMinor: 6000,
    discountType: "percent",
    discountValue: 0,
    stripsPerPack: 3,
  });
  assert.equal(line.lineGrossTotalMinor, 60000); // 600.00 EGP (NOT 1800!)
  assert.equal(line.lineNetTotalMinor, 60000);
  assert.equal(line.totalReceivedQty, 10);
  assert.equal(line.stripsPerPackSnapshot, 3);
  assert.equal(line.receivedBaseUnits, 30); // 30 strips enter stock
  assert.equal(line.effectiveUnitCostMinor, 2000); // 20.00 EGP per strip

  // WAC matches exact inventory valuation (30 * 2000 = 60000)
  const wac = computeWeightedAverageCost({
    existingQty: 0,
    existingAvgCostMinor: 0,
    incomingQty: line.receivedBaseUnits,
    incomingTotalCostMinor: line.lineNetTotalMinor,
  });
  assert.equal(wac, 2000);
  assert.equal(wac * line.receivedBaseUnits, 60000);
});

test("POS strip & pack selling lifecycle: 30 strips -> sell 1 strip (29 = 9p+2s) -> sell 1 pack (26 = 8p+2s) -> sell 4 strips (22 = 7p+1s)", () => {
  let stock = 30;
  const stripsPerPack = 3;
  const packPrice = 9000; // 90.00 EGP

  // 1. Sell 1 strip -> 30.00 EGP, deduct 1 strip
  const sale1 = resolveSaleItemUnitsAndPricing({
    isStripBased: true,
    stripsPerPack,
    packSellingPriceMinor: packPrice,
    saleUnit: "strip",
    saleQuantity: 1,
  });
  assert.equal(sale1.baseQuantity, 1);
  assert.equal(sale1.saleUnit, "strip");
  assert.equal(sale1.saleUnitPriceMinor, 3000);
  assert.equal(sale1.lineGrossMinor, 3000);

  stock -= sale1.baseQuantity;
  assert.equal(stock, 29);
  const d1 = decomposeStockUnits(stock, stripsPerPack, true);
  assert.equal(d1.completePacks, 9);
  assert.equal(d1.looseStrips, 2);

  // 2. Sell 1 complete package -> 90.00 EGP, deduct 3 strips
  const sale2 = resolveSaleItemUnitsAndPricing({
    isStripBased: true,
    stripsPerPack,
    packSellingPriceMinor: packPrice,
    saleUnit: "pack",
    saleQuantity: 1,
  });
  assert.equal(sale2.baseQuantity, 3);
  assert.equal(sale2.saleUnit, "pack");
  assert.equal(sale2.saleUnitPriceMinor, 9000);
  assert.equal(sale2.lineGrossMinor, 9000);

  stock -= sale2.baseQuantity;
  assert.equal(stock, 26);
  const d2 = decomposeStockUnits(stock, stripsPerPack, true);
  assert.equal(d2.completePacks, 8);
  assert.equal(d2.looseStrips, 2);

  // 3. Sell 4 strips -> 120.00 EGP, deduct 4 strips
  const sale3 = resolveSaleItemUnitsAndPricing({
    isStripBased: true,
    stripsPerPack,
    packSellingPriceMinor: packPrice,
    saleUnit: "strip",
    saleQuantity: 4,
  });
  assert.equal(sale3.baseQuantity, 4);
  assert.equal(sale3.lineGrossMinor, 12000);

  stock -= sale3.baseQuantity;
  assert.equal(stock, 22);
  const d3 = decomposeStockUnits(stock, stripsPerPack, true);
  assert.equal(d3.completePacks, 7);
  assert.equal(d3.looseStrips, 1);
});

test("pricing & rounding: custom strip price override & exact pack price on non-divisible pack totals", () => {
  // 100.00 EGP / 3 strips => strip price rounds half-up to 33.33 EGP (3333 minor),
  // while selling a complete pack still charges exact 100.00 EGP (10000 minor) with zero rounding drift!
  const defaultStrip = resolveEffectiveStripPriceMinor({
    packSellingPriceMinor: 10000,
    stripsPerPack: 3,
  });
  assert.equal(defaultStrip, 3333);

  const packSale = resolveSaleItemUnitsAndPricing({
    isStripBased: true,
    stripsPerPack: 3,
    packSellingPriceMinor: 10000,
    saleUnit: "pack",
    saleQuantity: 1,
  });
  assert.equal(packSale.lineGrossMinor, 10000);

  // Explicit owner strip selling price override (35.00 EGP/strip) does NOT overwrite 100.00 EGP pack price
  const customStripSale = resolveSaleItemUnitsAndPricing({
    isStripBased: true,
    stripsPerPack: 3,
    packSellingPriceMinor: 10000,
    stripSellingPriceMinor: 3500,
    saleUnit: "strip",
    saleQuantity: 1,
  });
  assert.equal(customStripSale.lineGrossMinor, 3500);
  assert.equal(customStripSale.saleUnitPriceMinor, 3500);
});

test("non-strip medicine rejects strip selling and preserves whole-pack behavior", () => {
  assert.throws(
    () =>
      resolveSaleItemUnitsAndPricing({
        isStripBased: false,
        stripsPerPack: 1,
        packSellingPriceMinor: 4500,
        saleUnit: "strip",
        saleQuantity: 1,
      }),
    /not strip-based/i,
  );

  const creamSale = resolveSaleItemUnitsAndPricing({
    isStripBased: false,
    stripsPerPack: 1,
    packSellingPriceMinor: 4500,
    saleUnit: "pack",
    saleQuantity: 2,
  });
  assert.equal(creamSale.baseQuantity, 2);
  assert.equal(creamSale.lineGrossMinor, 9000);
});

test("return refund math stays exact for both strip sales and complete-pack sales", () => {
  // Customer bought 2 packs (6 strips) for 180.00 EGP; returns 1 pack (3 strips) => 90.00 EGP
  assert.equal(
    computeReturnLineRefund({
      origLineTotalMinor: 18000,
      origQuantity: 6,
      returnQuantity: 3,
    }),
    9000,
  );
  // Customer bought 1 strip for 30.00 EGP; returns 1 strip => 30.00 EGP
  assert.equal(
    computeReturnLineRefund({
      origLineTotalMinor: 3000,
      origQuantity: 1,
      returnQuantity: 1,
    }),
    3000,
  );
});

test("catalog parser attaches packaging classification to eg_drugs records", () => {
  const { docs } = parseEgDrugsRecords([
    { id: "10", name: "Panadol 30 tabs", arabic: "بنادول 30 قرص", units: "3", price: "90" },
    { id: "11", name: "Fucidin 30gm cream", arabic: "فيوسيدين كريم", units: "2", price: "75" },
  ]);
  assert.equal(docs[0].isStripBased, true);
  assert.equal(docs[0].stripsPerPack, 3);
  assert.equal(docs[0].packagingType, "strip_pack");
  assert.equal(docs[1].isStripBased, false);
  assert.equal(docs[1].stripsPerPack, 1);
  assert.equal(docs[1].packagingType, "cream");
});

test("API schemas accept scanner confirm-link edits, packaging fields, and pack/strip sale & return fields", () => {
  const confirmOk = confirmLinkMedicineSchema(0).safeParse({
    body: {
      existingMedicineId: ID,
      catalogRefId: ID,
      brandName: "Panadol Extra Edited",
      brandNameAr: "بنادول إكسترا معدل",
      manufacturer: "GSK",
      dosageForm: "Tablets",
      concentration: "500mg",
      packageSize: "30 tabs",
      barcode: "4006381333931",
      isStripBased: true,
      stripsPerPack: 3,
      unitsPerStrip: 10,
      packagingType: "strip_pack",
      defaultPurchasePriceMinor: 6000,
      defaultSellingPriceMinor: 9000,
      defaultStripSellingPriceMinor: 3000,
    },
    headers: {},
  });
  assert.equal(confirmOk.success, true);

  const saleOk = createSaleSchema(0).safeParse({
    body: {
      branchId: ID,
      items: [
        { medicineId: ID, quantity: 1, saleUnit: "strip", saleQuantity: 1 },
        { medicineId: ID, quantity: 3, saleUnit: "pack", saleQuantity: 1 },
      ],
      payments: [{ paymentMethod: "cash", amountMinor: 12000 }],
    },
    headers: {},
  });
  assert.equal(saleOk.success, true);

  const retOk = createReturnSchema(0).safeParse({
    body: {
      salesInvoiceId: ID,
      items: [
        {
          salesInvoiceItemId: ID,
          quantity: 1,
          returnUnit: "strip",
          returnUnitQuantity: 1,
          condition: "sellable",
        },
      ],
      paymentMethod: "cash",
      reason: "Customer returned 1 strip",
    },
    headers: {},
  });
  assert.equal(retOk.success, true);

  const medOk = createMedicineSchema(0).safeParse({
    body: {
      brandName: "Concor 5mg",
      dosageForm: "Tablets",
      isStripBased: true,
      stripsPerPack: 3,
      packagingType: "strip_pack",
      defaultSellingPriceMinor: 9000,
      defaultStripSellingPriceMinor: 3200,
    },
    headers: {},
  });
  assert.equal(medOk.success, true);

  const searchOk = searchCatalogSchema(0).safeParse({
    query: { hasDuplicateBarcode: "true" },
    headers: {},
  });
  assert.equal(searchOk.success, true);
});
