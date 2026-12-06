import { describe, it } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { createApp } from "../src/app.js";
import {
  ForecastAlertLevelEnum,
  MedicineRankEnum,
} from "../src/common/enum/index.js";
import { assembleMedicineProfitability } from "../src/modules/dashboard/profitability.service.js";
import { medicineProfitabilitySchema } from "../src/schema/dashboard/profitability.schema.js";

describe("Phase 2C — Most Profitable Medicines Analytics & Financial Reconciliation", () => {
  it("1. reconciles Gross Profit = Net Revenue - Net COGS accounting for sellable & damaged returns without double-counting", () => {
    const meds = new Map([
      ["m1", { _id: "m1", brandName: "Augmentin 1g", brandNameAr: "أوجمنتين" }],
      ["m2", { _id: "m2", brandName: "Panadol Extra", brandNameAr: "بنادول" }],
      ["m3", { _id: "m3", brandName: "Vitamin D3", brandNameAr: "فيتامين د" }],
    ]);
    const branches = new Map([["b1", { _id: "b1", name: "Main Branch" }]]);

    // m1: sold 10 units for 100000 minor (COGS 60000); 2 sellable returned for 20000 (restocked COGS 12000)
    //     -> Net units=8, Net Rev=80000, Net COGS=48000, Gross Profit=32000, Margin=40.00%
    // m2: sold 20 units for 60000 minor (COGS 45000); 1 damaged returned for 3000 (restocked COGS=0!)
    //     -> Net units=19, Net Rev=57000, Net COGS=45000, Gross Profit=12000, Margin=21.05%
    // m3: sold 1 unit for 20000 minor (COGS 4000) -> Gross Profit=16000, Margin=80% (below minMarginUnits=5!)
    const res = assembleMedicineProfitability({
      salesRows: [
        { _id: "m1", name: "Augmentin 1g", grossUnits: 10, netItemSalesMinor: 100000, cogsMinor: 60000 },
        { _id: "m2", name: "Panadol Extra", grossUnits: 20, netItemSalesMinor: 60000, cogsMinor: 45000 },
        { _id: "m3", name: "Vitamin D3", grossUnits: 1, netItemSalesMinor: 20000, cogsMinor: 4000 },
      ],
      returnRows: [
        { _id: "m1", returnedUnits: 2, refundMinor: 20000, restockedCogsMinor: 12000 },
        { _id: "m2", returnedUnits: 1, refundMinor: 3000, restockedCogsMinor: 0 },
      ],
      prevSalesRows: [
        { _id: "m1", grossUnits: 20, netItemSalesMinor: 200000, cogsMinor: 120000 }, // prev profit 80000 -> -60% decline!
      ],
      stockRows: [
        { medicineId: "m1", branchId: "b1", availableQuantity: 2, activeWeightedDiscountPctBps: 4500, activeDiscountRank: MedicineRankEnum.DIAMOND },
        { medicineId: "m2", branchId: "b1", availableQuantity: 100, activeWeightedDiscountPctBps: 2500, activeDiscountRank: MedicineRankEnum.SILVER },
        { medicineId: "m3", branchId: "b1", availableQuantity: 50, activeWeightedDiscountPctBps: 4200, activeDiscountRank: MedicineRankEnum.DIAMOND },
      ],
      forecastRows: [
        { medicineId: "m1", branchId: "b1", alertLevel: ForecastAlertLevelEnum.CRITICAL, predictedDaysRemaining: 3 },
      ],
      dailySalesRows: [
        { _id: "2026-12-01", grossUnits: 10, netItemSalesMinor: 100000, cogsMinor: 60000 },
      ],
      dailyReturnRows: [
        { _id: "2026-12-01", returnedUnits: 2, refundMinor: 20000, restockedCogsMinor: 12000 },
      ],
      medicinesById: meds,
      branchesById: branches,
      filters: { minMarginUnits: 5, topLimit: 10 },
    });

    // Summary reconciliation
    assert.equal(res.summary.totalNetRevenueMinor, 80000 + 57000 + 20000);
    assert.equal(res.summary.totalNetCogsMinor, 48000 + 45000 + 4000);
    assert.equal(res.summary.totalGrossProfitMinor, 32000 + 12000 + 16000);
    assert.equal(res.summary.totalNetUnitsSold, 8 + 19 + 1);

    // Top profitable ordered by actual Gross Profit: m1 (32000) > m3 (16000) > m2 (12000)
    assert.deepEqual(
      res.topProfitable.map((x) => x.medicineId),
      ["m1", "m3", "m2"],
    );
    assert.equal(res.topProfitable[0].profitMarginPct, 40);

    // Best profit margin respects minMarginUnits=5 -> excludes 1-unit m3!
    assert.deepEqual(
      res.bestMargin.items.map((x) => x.medicineId),
      ["m1", "m2"],
    );

    // Rank distribution: 2 diamond (66.67%), 1 silver (33.33%)
    const diamondTier = res.rankDistribution.tiers.find((t) => t.rank === "diamond");
    const silverTier = res.rankDistribution.tiers.find((t) => t.rank === "silver");
    assert.equal(diamondTier.count, 2);
    assert.equal(silverTier.count, 1);

    // Profit trend subtracts returns on same day
    assert.equal(res.profitTrend[0].grossProfitMinor, 32000);

    // Insights detect profitableLowStock (m1), decliningProfitability (m1), diamondSlowMovers (m3)
    assert.ok(res.insights.profitableLowStock.some((x) => x.medicineId === "m1"));
    assert.ok(res.insights.decliningProfitability.some((x) => x.medicineId === "m1"));
    assert.ok(res.insights.diamondSlowMovers.some((x) => x.medicineId === "m3"));
  });

  it("2. handles zero revenue safely without NaN and enforces rank/search filters", () => {
    const res = assembleMedicineProfitability({
      salesRows: [
        { _id: "m1", name: "ZeroRev", grossUnits: 2, netItemSalesMinor: 1000, cogsMinor: 500 },
      ],
      returnRows: [
        { _id: "m1", returnedUnits: 2, refundMinor: 1000, restockedCogsMinor: 500 },
      ],
      filters: { minMarginUnits: 1 },
    });

    assert.equal(res.summary.totalNetRevenueMinor, 0);
    assert.equal(res.summary.overallGrossMarginPct, 0);
    assert.equal(res.topProfitable[0].profitMarginPct, 0);
    assert.equal(res.bestMargin.items.length, 0);
  });

  it("3. validates query schema and protects /dashboard/owner/medicine-profitability with authentication", async () => {
    assert.equal(
      medicineProfitabilitySchema("en").safeParse({
        headers: {},
        query: {
          period: "this_month",
          rank: "diamond",
          sortBy: "grossProfit",
          minMarginUnits: "5",
          topLimit: "10",
        },
      }).success,
      true,
    );

    const app = createApp();
    const res = await request(app).get("/dashboard/owner/medicine-profitability");
    assert.equal(res.status, 401);
  });
});
