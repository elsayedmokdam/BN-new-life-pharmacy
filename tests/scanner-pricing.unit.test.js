import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  computePurchaseLine,
  validateScannerItemPricing,
} from "../src/modules/accounting/costing.calc.js";
import { confirmLinkMedicineSchema } from "../src/schema/catalog/catalog.schema.js";
import {
  createPurchaseSchema,
  updatePurchaseSchema,
} from "../src/schema/purchase/purchase.schema.js";

const OID_BRANCH = "507f1f77bcf86cd799439011";
const OID_SUPPLIER = "507f1f77bcf86cd799439022";
const OID_MED = "507f1f77bcf86cd799439033";

describe("Barcode Scanner Purchase Pricing — Dual Mode (% & EGP) Backend Validation & Costing", () => {
  it("Mode 1 (Percentage %): computes Discount Amount (EGP) & Purchase Price accurately", () => {
    const res = validateScannerItemPricing({
      sellingPriceMinor: 9000, // 90.00 EGP
      pharmacistDiscountType: "percent",
      pharmacistDiscountPctBps: 2500, // 25.00%
    });
    assert.equal(res.sellingPriceMinor, 9000);
    assert.equal(res.pharmacistDiscountMinor, 2250); // 22.50 EGP
    assert.equal(res.unitPurchasePriceMinor, 6750); // 67.50 EGP
    assert.equal(res.pharmacistDiscountType, "percent");
    assert.equal(res.discountPctBps, 2500);

    // Non-round decimal % (12.50% of 19.99 EGP = 2.50 EGP rounded half-up -> 17.49 EGP)
    const dec = validateScannerItemPricing({
      sellingPriceMinor: 1999,
      pharmacistDiscountType: "percent",
      pharmacistDiscountPctBps: 1250,
    });
    assert.equal(dec.pharmacistDiscountMinor, 250);
    assert.equal(dec.unitPurchasePriceMinor, 1749);
  });

  it("Mode 2 (Fixed Amount EGP): computes Purchase Price & Discount % accurately", () => {
    const res = validateScannerItemPricing({
      sellingPriceMinor: 10000, // 100.00 EGP
      pharmacistDiscountType: "amount",
      pharmacistDiscountMinor: 2500, // 25.00 EGP
    });
    assert.equal(res.sellingPriceMinor, 10000);
    assert.equal(res.unitPurchasePriceMinor, 7500);
    assert.equal(res.pharmacistDiscountMinor, 2500);
    assert.equal(res.pharmacistDiscountType, "amount");
    assert.equal(res.discountPctBps, 2500); // 25.00%

    // Decimal edge case (19.99 - 0.10 = 19.89)
    const dec = validateScannerItemPricing({
      sellingPriceMinor: 1999,
      pharmacistDiscountMinor: 10,
    });
    assert.equal(dec.unitPurchasePriceMinor, 1989);
    assert.equal(dec.discountPctBps, 50); // 0.50%
  });

  it("Mode 3 (Direct Purchase Price): computes Discount Amount (EGP) & Discount % accurately", () => {
    const res = validateScannerItemPricing({
      sellingPriceMinor: 9000, // 90.00 EGP
      unitPurchasePriceMinor: 6000, // 60.00 EGP
    });
    assert.equal(res.pharmacistDiscountMinor, 3000);
    assert.equal(res.discountPctBps, 3333); // 33.33%

    // Zero discount (Purchase Price === Selling Price) is valid
    const zeroDisc = validateScannerItemPricing({
      sellingPriceMinor: 5000,
      unitPurchasePriceMinor: 5000,
    });
    assert.equal(zeroDisc.pharmacistDiscountMinor, 0);
    assert.equal(zeroDisc.discountPctBps, 0);
  });

  it("rejects invalid/missing/inconsistent values in both % and EGP modes", () => {
    // Missing selling price
    assert.throws(
      () => validateScannerItemPricing({ unitPurchasePriceMinor: 5000 }),
      /Selling price is required/i,
    );
    // Zero selling price
    assert.throws(
      () =>
        validateScannerItemPricing({
          sellingPriceMinor: 0,
          pharmacistDiscountPctBps: 1000,
        }),
      /Selling price is required/i,
    );
    // Selling price only
    assert.throws(
      () => validateScannerItemPricing({ sellingPriceMinor: 10000 }),
      /Either Purchase Price or Discount/i,
    );
    // Negative %
    assert.throws(
      () =>
        validateScannerItemPricing({
          sellingPriceMinor: 10000,
          pharmacistDiscountType: "percent",
          pharmacistDiscountPctBps: -500,
        }),
      /Discount percentage cannot be negative/i,
    );
    // > 100%
    assert.throws(
      () =>
        validateScannerItemPricing({
          sellingPriceMinor: 10000,
          pharmacistDiscountType: "percent",
          pharmacistDiscountPctBps: 10500,
        }),
      /Discount percentage cannot exceed 100%/i,
    );
    // === 100% (Purchase Price becomes 0)
    assert.throws(
      () =>
        validateScannerItemPricing({
          sellingPriceMinor: 10000,
          pharmacistDiscountType: "percent",
          pharmacistDiscountPctBps: 10000,
        }),
      /Discount percentage must be less than 100%/i,
    );
    // Negative fixed amount
    assert.throws(
      () =>
        validateScannerItemPricing({
          sellingPriceMinor: 10000,
          pharmacistDiscountMinor: -100,
        }),
      /Discount cannot be negative/i,
    );
    // Fixed amount > Selling Price
    assert.throws(
      () =>
        validateScannerItemPricing({
          sellingPriceMinor: 10000,
          pharmacistDiscountMinor: 10500,
        }),
      /Discount cannot exceed selling price/i,
    );
    // Fixed amount === Selling Price
    assert.throws(
      () =>
        validateScannerItemPricing({
          sellingPriceMinor: 10000,
          pharmacistDiscountMinor: 10000,
        }),
      /Purchase price must be greater than zero/i,
    );
    // Purchase Price > Selling Price
    assert.throws(
      () =>
        validateScannerItemPricing({
          sellingPriceMinor: 10000,
          unitPurchasePriceMinor: 12000,
        }),
      /Purchase price cannot exceed selling price/i,
    );
    // Inconsistent % + purchase amount
    assert.throws(
      () =>
        validateScannerItemPricing({
          sellingPriceMinor: 10000,
          pharmacistDiscountType: "percent",
          pharmacistDiscountPctBps: 2500,
          unitPurchasePriceMinor: 8000, // should be 7500
        }),
      /inconsistent/i,
    );
    // Inconsistent EGP amount + purchase price
    assert.throws(
      () =>
        validateScannerItemPricing({
          sellingPriceMinor: 10000,
          pharmacistDiscountType: "amount",
          unitPurchasePriceMinor: 7000,
          pharmacistDiscountMinor: 2000,
        }),
      /inconsistent/i,
    );
  });

  it("enforces dual-mode scanner pricing in confirmLinkMedicineSchema while keeping non-scanner callers backward compatible", () => {
    const schema = confirmLinkMedicineSchema("en");

    // Scanner payload in % mode succeeds
    const validPct = schema.safeParse({
      headers: {},
      body: {
        brandName: "Panadol Extra",
        pricingSource: "barcode_scan",
        defaultSellingPriceMinor: 9000,
        defaultPurchasePriceMinor: 6750,
        pharmacistDiscountMinor: 2250,
        pharmacistDiscountType: "percent",
        pharmacistDiscountPctBps: 2500,
      },
    });
    assert.equal(validPct.success, true);

    // Scanner payload in fixed EGP mode succeeds
    const validAmt = schema.safeParse({
      headers: {},
      body: {
        brandName: "Panadol Extra",
        pricingSource: "barcode_scan",
        defaultSellingPriceMinor: 9000,
        defaultPurchasePriceMinor: 6000,
        pharmacistDiscountMinor: 3000,
        pharmacistDiscountType: "amount",
        pharmacistDiscountPctBps: 3333,
      },
    });
    assert.equal(validAmt.success, true);

    // Scanner payload with Selling Price only is rejected
    assert.equal(
      schema.safeParse({
        headers: {},
        body: {
          brandName: "Panadol Extra",
          pricingSource: "barcode_scan",
          defaultSellingPriceMinor: 9000,
        },
      }).success,
      false,
    );

    // Scanner payload with Purchase > Selling is rejected
    assert.equal(
      schema.safeParse({
        headers: {},
        body: {
          brandName: "Panadol Extra",
          pricingSource: "barcode_scan",
          defaultSellingPriceMinor: 9000,
          defaultPurchasePriceMinor: 9500,
        },
      }).success,
      false,
    );

    // Non-scanner OCR payload remains backward compatible
    assert.equal(
      schema.safeParse({
        headers: {},
        body: {
          brandName: "Panadol Extra",
          pricingSource: "ocr_item",
          defaultSellingPriceMinor: 9000,
        },
      }).success,
      true,
    );
  });

  it("enforces dual-mode scanner pricing in createPurchaseSchema & updatePurchaseSchema while keeping manual entry untouched", () => {
    const createSchema = createPurchaseSchema("en");
    const updateSchema = updatePurchaseSchema("en");

    // Valid % mode scanner item
    const validPctItem = {
      medicineId: OID_MED,
      quantity: 5,
      bonusQuantity: 1,
      unitPurchasePriceMinor: 7500,
      sellingPriceMinor: 10000,
      pharmacistDiscountMinor: 2500,
      pharmacistDiscountType: "percent",
      pharmacistDiscountPctBps: 2500,
      pricingSource: "barcode_scan",
      discountType: "percent",
      discountValue: 0,
      batchNumber: "B-101",
      expiryDate: "2028-01-01",
    };
    assert.equal(
      createSchema.safeParse({
        headers: {},
        body: {
          branchId: OID_BRANCH,
          supplierId: OID_SUPPLIER,
          invoiceDate: "2026-12-05",
          items: [validPctItem],
        },
      }).success,
      true,
    );

    // Invalid inconsistent scanner item rejected on both create & update
    const badItem = {
      ...validPctItem,
      pharmacistDiscountPctBps: 3000, // conflicts with 7500/2500 on 10000
    };
    assert.equal(
      createSchema.safeParse({
        headers: {},
        body: {
          branchId: OID_BRANCH,
          supplierId: OID_SUPPLIER,
          invoiceDate: "2026-12-05",
          items: [badItem],
        },
      }).success,
      false,
    );
    assert.equal(
      updateSchema.safeParse({
        headers: {},
        params: { id: OID_BRANCH },
        body: { items: [badItem] },
      }).success,
      false,
    );

    // Manual purchase item without sellingPriceMinor remains untouched
    assert.equal(
      createSchema.safeParse({
        headers: {},
        body: {
          branchId: OID_BRANCH,
          supplierId: OID_SUPPLIER,
          invoiceDate: "2026-12-05",
          items: [
            {
              medicineId: OID_MED,
              quantity: 10,
              unitPurchasePriceMinor: 4200,
              discountType: "percent",
              discountValue: 500,
              batchNumber: "M-001",
              expiryDate: "2028-01-01",
            },
          ],
        },
      }).success,
      true,
    );
  });

  it("computes purchase line totals and effective unit cost with zero double-discounting for % and EGP scanner items", () => {
    const resolved = validateScannerItemPricing({
      sellingPriceMinor: 10000,
      pharmacistDiscountType: "percent",
      pharmacistDiscountPctBps: 2500,
    });
    const line = computePurchaseLine({
      quantity: 10,
      bonusQuantity: 2,
      unitPurchasePriceMinor: resolved.unitPurchasePriceMinor,
      discountType: "percent",
      discountValue: 0,
      stripsPerPack: 3,
    });

    assert.equal(line.lineGrossTotalMinor, 75000);
    assert.equal(line.lineDiscountMinor, 0);
    assert.equal(line.lineNetTotalMinor, 75000);
    assert.equal(line.receivedBaseUnits, 36);
    assert.equal(line.effectiveUnitCostMinor, 2083);
  });
});
