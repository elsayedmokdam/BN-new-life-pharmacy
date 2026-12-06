import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MedicineRankEnum, RoleEnum } from "../src/common/enum/index.js";
import {
  classifyDiscountRank,
  computePurchaseItemDiscountRank,
  computeWeightedActiveStockRank,
} from "../src/modules/accounting/medicineRank.calc.js";
import {
  serializeBatchRow,
  serializeStockRow,
} from "../src/modules/inventory/inventory.serializer.js";

describe("Phase 2B — Medicine Purchase Discount Ranking (Diamond / Gold / Silver / Bronze)", () => {
  it("1. enforces exact discount percentage boundaries (>40% Diamond, 30-40% Gold, 20-<30% Silver, <20% Bronze)", () => {
    assert.equal(classifyDiscountRank(4500), MedicineRankEnum.DIAMOND);
    assert.equal(classifyDiscountRank(4001), MedicineRankEnum.DIAMOND);
    assert.equal(classifyDiscountRank(4000), MedicineRankEnum.GOLD);
    assert.equal(classifyDiscountRank(3500), MedicineRankEnum.GOLD);
    assert.equal(classifyDiscountRank(3000), MedicineRankEnum.GOLD);
    assert.equal(classifyDiscountRank(2999), MedicineRankEnum.SILVER);
    assert.equal(classifyDiscountRank(2500), MedicineRankEnum.SILVER);
    assert.equal(classifyDiscountRank(2000), MedicineRankEnum.SILVER);
    assert.equal(classifyDiscountRank(1999), MedicineRankEnum.BRONZE);
    assert.equal(classifyDiscountRank(1500), MedicineRankEnum.BRONZE);
    assert.equal(classifyDiscountRank(0), MedicineRankEnum.BRONZE);
    assert.equal(classifyDiscountRank(-500), MedicineRankEnum.BRONZE);
    assert.equal(classifyDiscountRank(null), null);
  });

  it("2. uses confirmed effective pack cost formula lineNetTotalMinor / (paidQuantity + bonusQuantity)", () => {
    // Selling = 100.00 EGP (10000), buy 10 paid + 5 bonus at 75.00 EGP/pack -> lineNet = 75000
    // Effective pack cost = 75000 / (10 + 5) = 5000 (50.00 EGP) -> 50% discount -> DIAMOND!
    const withBonus = computePurchaseItemDiscountRank({
      sellingPriceMinor: 10000,
      lineNetTotalMinor: 75000,
      quantity: 10,
      bonusQuantity: 5,
    });
    assert.equal(withBonus.effectivePackCostMinor, 5000);
    assert.equal(withBonus.discountPctBps, 5000);
    assert.equal(withBonus.discountPct, 50);
    assert.equal(withBonus.rank, MedicineRankEnum.DIAMOND);

    // Without bonus: 75000 / 10 = 7500 (75.00 EGP) -> 25% discount -> SILVER
    const noBonus = computePurchaseItemDiscountRank({
      sellingPriceMinor: 10000,
      lineNetTotalMinor: 75000,
      quantity: 10,
      bonusQuantity: 0,
    });
    assert.equal(noBonus.effectivePackCostMinor, 7500);
    assert.equal(noBonus.discountPctBps, 2500);
    assert.equal(noBonus.rank, MedicineRankEnum.SILVER);

    // Zero or invalid selling price -> safely returns null without NaN
    const zeroSell = computePurchaseItemDiscountRank({
      sellingPriceMinor: 0,
      lineNetTotalMinor: 5000,
      quantity: 1,
      bonusQuantity: 0,
    });
    assert.equal(zeroSell.discountPctBps, null);
    assert.equal(zeroSell.rank, null);
  });

  it("3. computes weighted active-stock rank across mixed batches without altering historical batch snapshots", () => {
    const batchBronze = { remainingQuantity: 90, purchaseDiscountPctBps: 1500, purchaseDiscountRank: "bronze" };
    const batchDiamond = { remainingQuantity: 10, purchaseDiscountPctBps: 4500, purchaseDiscountRank: "diamond" };

    // Weighted avg = (90*1500 + 10*4500)/100 = 1800 bps (18%) -> Bronze
    const mixed = computeWeightedActiveStockRank([batchBronze, batchDiamond]);
    assert.equal(mixed.activeWeightedDiscountPctBps, 1800);
    assert.equal(mixed.activeDiscountRank, MedicineRankEnum.BRONZE);

    // Once Bronze batch depletes to 0, active rank updates to Diamond while batchBronze retains "bronze"
    const depletedBronze = { ...batchBronze, remainingQuantity: 0 };
    const afterDepletion = computeWeightedActiveStockRank([depletedBronze, batchDiamond]);
    assert.equal(afterDepletion.activeWeightedDiscountPctBps, 4500);
    assert.equal(afterDepletion.activeDiscountRank, MedicineRankEnum.DIAMOND);
    assert.equal(depletedBronze.purchaseDiscountRank, "bronze");
  });

  it("4. enforces strict Owner-only visibility for rank & supplier discount fields in stock/batch serializers", () => {
    const stockDoc = {
      _id: "s1",
      branchId: "b1",
      medicineId: "m1",
      availableQuantity: 20,
      weightedAvgCostMinor: 5500,
      sellingPriceMinor: 10000,
      activeWeightedDiscountPctBps: 4500,
      activeDiscountRank: MedicineRankEnum.DIAMOND,
      stockStatus: "in_stock",
    };
    const ownerStock = serializeStockRow(stockDoc, RoleEnum.OWNER);
    const staffStock = serializeStockRow(stockDoc, RoleEnum.STAFF);
    assert.equal(ownerStock.activeDiscountRank, MedicineRankEnum.DIAMOND);
    assert.equal(ownerStock.activeWeightedDiscountPctBps, 4500);
    assert.equal(staffStock.activeDiscountRank, undefined);
    assert.equal(staffStock.activeWeightedDiscountPctBps, undefined);

    const batchDoc = {
      _id: "bt1",
      branchId: "b1",
      medicineId: "m1",
      batchNumber: "B1",
      originalQuantity: 10,
      bonusQuantity: 0,
      remainingQuantity: 10,
      unitPurchasePriceMinor: 6000,
      effectiveUnitCostMinor: 6000,
      sellingPriceSnapshotMinor: 10000,
      purchaseDiscountPctBps: 4000,
      purchaseDiscountRank: MedicineRankEnum.GOLD,
      expiryDate: new Date("2028-01-01"),
      status: "active",
    };
    const ownerBatch = serializeBatchRow(batchDoc, RoleEnum.OWNER);
    const staffBatch = serializeBatchRow(batchDoc, RoleEnum.STAFF);
    assert.equal(ownerBatch.purchaseDiscountRank, MedicineRankEnum.GOLD);
    assert.equal(ownerBatch.purchaseDiscountPctBps, 4000);
    assert.equal(staffBatch.purchaseDiscountRank, undefined);
    assert.equal(staffBatch.purchaseDiscountPctBps, undefined);
    assert.equal(staffBatch.sellingPriceSnapshotMinor, undefined);
  });
});
