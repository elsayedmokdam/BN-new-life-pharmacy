import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import request from "supertest";
import { DateTime } from "luxon";
import { createApp } from "../src/app.js";
import {
  ForecastAlertLevelEnum,
  ForecastDataQualityEnum,
  SaleStatusEnum,
  StockStatusEnum,
  TransferStatusEnum,
} from "../src/common/enum/index.js";
import {
  alertLevelToStockStatus,
  computeMedicineForecast,
  DEFAULT_FORECASTING_CONFIG,
  evaluateAlertTransition,
} from "../src/modules/inventory/forecasting.calc.js";
import {
  recalculateForecastsForOwner,
  scheduleForecastRecalculation,
} from "../src/modules/inventory/forecasting.service.js";
import { buildPredictiveStockAlertKey } from "../src/common/services/notification.service.js";
import {
  NotificationModel,
  NotificationSettingModel,
  PharmacyStockModel,
  SalesInvoiceItemModel,
  SettingModel,
  StaffPharmacyModel,
  StockBatchModel,
  StockForecastModel,
  StockTransferModel,
  SubscriptionModel,
  TenantMedicineSettingModel,
  UserModel,
} from "../src/DB/models/index.js";
import {
  listForecastsSchema,
  updateMedicineForecastSettingsSchema,
} from "../src/schema/inventory/forecasting.schema.js";
import { updateInventorySettingsSchema } from "../src/schema/settings/settings.schema.js";

const NOW = new Date("2026-06-15T12:00:00Z");
const TZ = "Africa/Cairo";
const TODAY_LOCAL = DateTime.fromJSDate(NOW, { zone: TZ }).startOf("day");

const makeDailyMap = (entries) => {
  const map = new Map();
  for (const [daysAgo, qty] of entries) {
    map.set(TODAY_LOCAL.minus({ days: daysAgo }).toISODate(), qty);
  }
  return map;
};

describe("Smart Inventory Forecasting & Predictive Stock Alerts", () => {
  it("1. computes average daily & monthly sales over 90 calendar days including zero-sale days", () => {
    // 180 units sold spread over 18 days out of 90 -> 2.00/day, 60.00/month
    const entries = [];
    for (let i = 0; i < 18; i += 1) {
      entries.push([i * 5, 10]); // every 5th day across all 90 days
    }
    const res = computeMedicineForecast({
      availableSellableStock: 100,
      dailyNetSalesByKey: makeDailyMap(entries),
      firstObservedAt: TODAY_LOCAL.minus({ days: 120 }).toJSDate(),
      timezone: TZ,
      now: NOW,
    });

    assert.equal(res.analysisPeriodDays, 90);
    assert.equal(res.rawNetSoldQty, 180);
    assert.equal(res.avgDailySales, 2);
    assert.equal(res.avgMonthlySales, 60);
    assert.equal(res.dataQuality, ForecastDataQualityEnum.SUFFICIENT);
    assert.equal(res.alertLevel, ForecastAlertLevelEnum.NORMAL);
    assert.equal(res.stockStatus, StockStatusEnum.IN_STOCK);
  });

  it("2. applies 50/30/20 weighted demand favoring recent 30-day sales over older buckets", () => {
    // Recent 30d: 180 units (6/day)
    // Middle 30d: 90 units (3/day)
    // Oldest 30d: 30 units (1/day)
    // Expected weighted demand = 0.50*6 + 0.30*3 + 0.20*1 = 3.0 + 0.9 + 0.2 = 4.10/day
    const entries = [];
    for (let d = 0; d < 30; d += 1) entries.push([d, 6]);
    for (let d = 30; d < 60; d += 1) entries.push([d, 3]);
    for (let d = 60; d < 90; d += 1) entries.push([d, 1]);

    const res = computeMedicineForecast({
      availableSellableStock: 41, // 41 / 4.1 = 10.0 days -> WARNING (7-14d)
      dailyNetSalesByKey: makeDailyMap(entries),
      firstObservedAt: TODAY_LOCAL.minus({ days: 120 }).toJSDate(),
      timezone: TZ,
      now: NOW,
    });

    assert.deepEqual(res.bucketRates.weights, DEFAULT_FORECASTING_CONFIG.weights);
    assert.equal(res.bucketRates.recentDaily, 6);
    assert.equal(res.bucketRates.middleDaily, 3);
    assert.equal(res.bucketRates.oldestDaily, 1);
    assert.equal(res.forecastedDailyDemand, 4.1);
    assert.equal(res.predictedDaysRemaining, 10);
    assert.equal(res.alertLevel, ForecastAlertLevelEnum.WARNING);
    assert.equal(res.stockStatus, StockStatusEnum.LOW_STOCK);
    assert.equal(
      DateTime.fromJSDate(res.predictedStockoutDate, { zone: TZ }).toISODate(),
      TODAY_LOCAL.plus({ days: 10 }).toISODate(),
    );
  });

  it("3. caps extreme one-time outlier spikes without distorting ordinary demand", () => {
    // 29 ordinary days of 2 units/day + 1 huge one-time institutional order of 200 units
    const entries = [];
    for (let d = 0; d < 29; d += 1) entries.push([d, 2]);
    entries.push([29, 200]);

    const res = computeMedicineForecast({
      availableSellableStock: 100,
      dailyNetSalesByKey: makeDailyMap(entries),
      firstObservedAt: TODAY_LOCAL.minus({ days: 120 }).toJSDate(),
      timezone: TZ,
      now: NOW,
    });

    assert.equal(res.outliersCappedCount, 1);
    assert.ok(res.adjustedNetSoldQty < res.rawNetSoldQty);
    assert.ok(res.forecastedDailyDemand < 5, "Capped demand stays close to ordinary velocity");
  });

  it("4. classifies insufficient_data, no_demand, and ALWAYS flags out_of_stock on 0 sellable stock regardless of history", () => {
    // Brand-new medicine (3 days old, 1 sale day, 50 units in stock) -> insufficient_data
    const newMed = computeMedicineForecast({
      availableSellableStock: 50,
      dailyNetSalesByKey: makeDailyMap([[1, 2]]),
      firstObservedAt: TODAY_LOCAL.minus({ days: 2 }).toJSDate(),
      timezone: TZ,
      now: NOW,
    });
    assert.equal(newMed.dataQuality, ForecastDataQualityEnum.INSUFFICIENT_DATA);
    assert.equal(newMed.alertLevel, ForecastAlertLevelEnum.NORMAL);
    assert.equal(newMed.predictedDaysRemaining, null);
    assert.equal(newMed.predictedStockoutDate, null);

    // Brand-new medicine with 0 sellable stock -> MUST still trigger out_of_stock!
    const newOutOfStock = computeMedicineForecast({
      availableSellableStock: 0,
      dailyNetSalesByKey: new Map(),
      firstObservedAt: TODAY_LOCAL.minus({ days: 1 }).toJSDate(),
      timezone: TZ,
      now: NOW,
    });
    assert.equal(newOutOfStock.dataQuality, ForecastDataQualityEnum.INSUFFICIENT_DATA);
    assert.equal(newOutOfStock.alertLevel, ForecastAlertLevelEnum.OUT_OF_STOCK);
    assert.equal(newOutOfStock.stockStatus, StockStatusEnum.OUT_OF_STOCK);
    assert.equal(newOutOfStock.predictedDaysRemaining, 0);

    // Established medicine (60 days old) with 0 sales -> no_demand (no division by zero!)
    const zeroDemand = computeMedicineForecast({
      availableSellableStock: 25,
      dailyNetSalesByKey: new Map(),
      firstObservedAt: TODAY_LOCAL.minus({ days: 60 }).toJSDate(),
      timezone: TZ,
      now: NOW,
    });
    assert.equal(zeroDemand.dataQuality, ForecastDataQualityEnum.NO_DEMAND);
    assert.equal(zeroDemand.alertLevel, ForecastAlertLevelEnum.NORMAL);
    assert.equal(zeroDemand.stockStatus, StockStatusEnum.IN_STOCK);
    assert.equal(zeroDemand.predictedDaysRemaining, null);
    assert.equal(zeroDemand.suggestedReorderUnits, 0);
  });

  it("5. applies exact coverage thresholds (6d Critical, 14d Warning, 30d Approaching Low, >30d Normal) and custom overrides", () => {
    // Steady 1 unit/day over 90 days -> daysRemaining === availableSellableStock
    const steadyMap = makeDailyMap(Array.from({ length: 90 }, (_, d) => [d, 1]));
    const obs = TODAY_LOCAL.minus({ days: 100 }).toJSDate();

    assert.equal(
      computeMedicineForecast({ availableSellableStock: 0, dailyNetSalesByKey: steadyMap, firstObservedAt: obs, timezone: TZ, now: NOW }).alertLevel,
      ForecastAlertLevelEnum.OUT_OF_STOCK,
    );
    assert.equal(
      computeMedicineForecast({ availableSellableStock: 6, dailyNetSalesByKey: steadyMap, firstObservedAt: obs, timezone: TZ, now: NOW }).alertLevel,
      ForecastAlertLevelEnum.CRITICAL,
    );
    assert.equal(
      computeMedicineForecast({ availableSellableStock: 14, dailyNetSalesByKey: steadyMap, firstObservedAt: obs, timezone: TZ, now: NOW }).alertLevel,
      ForecastAlertLevelEnum.WARNING,
    );
    assert.equal(
      computeMedicineForecast({ availableSellableStock: 30, dailyNetSalesByKey: steadyMap, firstObservedAt: obs, timezone: TZ, now: NOW }).alertLevel,
      ForecastAlertLevelEnum.APPROACHING_LOW,
    );
    assert.equal(
      computeMedicineForecast({ availableSellableStock: 31, dailyNetSalesByKey: steadyMap, firstObservedAt: obs, timezone: TZ, now: NOW }).alertLevel,
      ForecastAlertLevelEnum.NORMAL,
    );

    // Custom tenant coverage thresholds (critical=10, warning=20, approachingLow=45)
    const custom = computeMedicineForecast({
      availableSellableStock: 9,
      dailyNetSalesByKey: steadyMap,
      firstObservedAt: obs,
      tenantForecasting: { criticalDays: 10, warningDays: 20, approachingLowDays: 45 },
      timezone: TZ,
      now: NOW,
    });
    assert.equal(custom.alertLevel, ForecastAlertLevelEnum.CRITICAL);
    assert.equal(alertLevelToStockStatus(custom.alertLevel, 9), StockStatusEnum.LOW_STOCK);
  });

  it("6. calculates smart reorder point, pack conversion for strip-based medicines, approved incoming stock offset, and approximate lead-time flag", () => {
    // 2 strips/day demand on a 3-strip/pack medicine
    const map = makeDailyMap(Array.from({ length: 90 }, (_, d) => [d, 2]));
    const obs = TODAY_LOCAL.minus({ days: 100 }).toJSDate();

    // Unknown lead time -> falls back to 7d with leadTimeApproximate=true
    // safety = ceil(2*7) = 14, reorderPoint = ceil(2*7) + 14 = 28
    // target = ceil(2*(7+30)) + 14 = 88
    // current stock = 10 strips + confirmed incoming transfer = 20 strips -> need 88 - 30 = 58 strips -> ceil(58/3) = 20 packs
    const approx = computeMedicineForecast({
      availableSellableStock: 10,
      confirmedIncomingStock: 20,
      dailyNetSalesByKey: map,
      firstObservedAt: obs,
      isStripBased: true,
      stripsPerPack: 3,
      timezone: TZ,
      now: NOW,
    });

    assert.equal(approx.leadTimeApproximate, true);
    assert.equal(approx.effectiveLeadTimeDays, 7);
    assert.equal(approx.safetyStockUnits, 14);
    assert.equal(approx.reorderPointUnits, 28);
    assert.equal(approx.targetStockUnits, 88);
    assert.equal(approx.suggestedReorderUnits, 58);
    assert.equal(approx.suggestedReorderPacks, 20);

    // Explicit medicine-specific leadTimeDays=4, safetyStockDays=5, desiredCoverageDays=20
    const exact = computeMedicineForecast({
      availableSellableStock: 10,
      confirmedIncomingStock: 0,
      dailyNetSalesByKey: map,
      firstObservedAt: obs,
      medicineForecasting: {
        leadTimeDays: 4,
        safetyStockDays: 5,
        desiredCoverageDays: 20,
      },
      timezone: TZ,
      now: NOW,
    });
    assert.equal(exact.leadTimeApproximate, false);
    assert.equal(exact.effectiveLeadTimeDays, 4);
    assert.equal(exact.safetyStockUnits, 10);
    assert.equal(exact.reorderPointUnits, 18); // ceil(2*4) + 10
    assert.equal(exact.targetStockUnits, 58); // ceil(2*(4+20)) + 10
    assert.equal(exact.suggestedReorderUnits, 48); // 58 - 10
  });

  it("7. prevents duplicate notifications per recipient on repeated runs and re-notifies only after state transition or recovery", () => {
    // 1. Entering warning from normal -> notify!
    const t1 = evaluateAlertTransition({
      prevNotifiedAlertLevel: null,
      newAlertLevel: ForecastAlertLevelEnum.WARNING,
      alertsEnabled: true,
    });
    assert.equal(t1.shouldNotify, true);
    assert.equal(t1.severity, "warning");
    assert.equal(t1.nextLastNotifiedAlertLevel, ForecastAlertLevelEnum.WARNING);

    // 2. Repeated recalculation staying in warning -> DO NOT duplicate!
    const t2 = evaluateAlertTransition({
      prevNotifiedAlertLevel: ForecastAlertLevelEnum.WARNING,
      newAlertLevel: ForecastAlertLevelEnum.WARNING,
      alertsEnabled: true,
    });
    assert.equal(t2.shouldNotify, false);
    assert.equal(t2.shouldResolve, false);

    // 3. Escalation warning -> critical -> notify!
    const t3 = evaluateAlertTransition({
      prevNotifiedAlertLevel: ForecastAlertLevelEnum.WARNING,
      newAlertLevel: ForecastAlertLevelEnum.CRITICAL,
      alertsEnabled: true,
    });
    assert.equal(t3.shouldNotify, true);
    assert.equal(t3.severity, "critical");

    // 4. Recovery critical -> normal -> resolve & clear notified state!
    const t4 = evaluateAlertTransition({
      prevNotifiedAlertLevel: ForecastAlertLevelEnum.CRITICAL,
      newAlertLevel: ForecastAlertLevelEnum.NORMAL,
      alertsEnabled: true,
    });
    assert.equal(t4.shouldNotify, false);
    assert.equal(t4.shouldResolve, true);
    assert.equal(t4.nextLastNotifiedAlertLevel, null);

    // 5. Relapse normal -> critical after recovery -> notifies again!
    const t5 = evaluateAlertTransition({
      prevNotifiedAlertLevel: t4.nextLastNotifiedAlertLevel,
      newAlertLevel: ForecastAlertLevelEnum.CRITICAL,
      alertsEnabled: true,
    });
    assert.equal(t5.shouldNotify, true);

    // 6. Per-recipient alertKey isolation: Owner & Staff have distinct keys for same (branch, med)
    const ownerKey = buildPredictiveStockAlertKey("branch1", "med1", "owner1");
    const staffKey = buildPredictiveStockAlertKey("branch1", "med1", "staff1");
    assert.notEqual(ownerKey, staffKey);
  });

  it("8. enforces coverage threshold ordering, backward compatibility, and authenticated HTTP contract on forecasting routes", async () => {
    const invSchema = updateInventorySettingsSchema("en");

    // Valid predictive thresholds + legacy defaultMinStockThreshold both accepted
    assert.equal(
      invSchema.safeParse({
        headers: {},
        body: {
          defaultMinStockThreshold: 10,
          forecasting: {
            analysisPeriodDays: 90,
            criticalDays: 6,
            warningDays: 14,
            approachingLowDays: 30,
            defaultLeadTimeDays: 5,
            defaultSafetyStockDays: 7,
            defaultReorderCoverageDays: 30,
          },
        },
      }).success,
      true,
    );

    // Invalid ordering (warning <= critical) rejected
    assert.equal(
      invSchema.safeParse({
        headers: {},
        body: {
          forecasting: {
            criticalDays: 15,
            warningDays: 14,
            approachingLowDays: 30,
          },
        },
      }).success,
      false,
    );

    // Query & medicine-settings schemas accept valid filters
    assert.equal(
      listForecastsSchema("en").safeParse({
        headers: {},
        query: {
          alertLevel: "critical",
          dataQuality: "sufficient",
          sortBy: "urgency",
          needsReorder: "true",
        },
      }).success,
      true,
    );
    assert.equal(
      updateMedicineForecastSettingsSchema("en").safeParse({
        headers: {},
        params: { medicineId: "507f1f77bcf86cd799439011" },
        body: {
          analysisPeriodDays: 60,
          leadTimeDays: 4,
          safetyStockDays: 5,
          desiredCoverageDays: 21,
          alertsEnabled: true,
        },
      }).success,
      true,
    );

    // HTTP contract: all new endpoints require authentication (never publicly exposed)
    const app = createApp();
    for (const [method, path] of [
      ["get", "/inventory/forecasts"],
      ["get", "/inventory/forecasts/summary"],
      ["get", "/inventory/forecasts/507f1f77bcf86cd799439011/507f1f77bcf86cd799439022"],
      ["post", "/inventory/forecasts/recalculate"],
      ["patch", "/inventory/forecasts/medicine-settings/507f1f77bcf86cd799439022"],
    ]) {
      const res = await request(app)[method](path);
      assert.equal(res.status, 401, `${method.toUpperCase()} ${path} should return 401`);
    }
  });

  it("9. recalculateForecastsForOwner enforces tenant/branch isolation, excludes cancelled sales & expired batches, counts only approved incoming transfers, syncs stockStatus, and notifies Owner + branch staff independently", async (t) => {
    const ownerId = new mongoose.Types.ObjectId();
    const branchId = new mongoose.Types.ObjectId();
    const medId = new mongoose.Types.ObjectId();
    const staffId = new mongoose.Types.ObjectId();
    const stockRowId = new mongoose.Types.ObjectId();

    const capturedPipelines = {};
    let forecastOps = [];
    let stockOps = [];
    const createdNotifications = [];

    t.mock.method(SubscriptionModel, "findOne", () => ({
      sort: () => ({
        lean: async () => ({
          ownerId,
          status: "active",
          expiresAt: new Date(Date.now() + 30 * 86_400_000),
          planSnapshot: { features: { inventoryForecasting: true } },
        }),
      }),
    }));

    t.mock.method(SettingModel, "findOne", () => ({
      session: () => ({
        lean: async () => ({
          scope: "tenant",
          ownerId,
          timezone: TZ,
          forecasting: {
            analysisPeriodDays: 90,
            criticalDays: 6,
            warningDays: 14,
            approachingLowDays: 30,
          },
        }),
      }),
    }));

    t.mock.method(PharmacyStockModel, "find", (filter) => {
      capturedPipelines.stockFilter = filter;
      return {
        select: () => ({
          populate: () => ({
            populate: () => ({
              lean: async () => [
                {
                  _id: stockRowId,
                  branchId: { _id: branchId, name: "Main Branch" },
                  medicineId: {
                    _id: medId,
                    brandName: "Augmentin 1g",
                    brandNameAr: "أوجمنتين 1 جم",
                    isStripBased: true,
                    stripsPerPack: 2,
                  },
                  availableQuantity: 10,
                  stockStatus: StockStatusEnum.IN_STOCK,
                  createdAt: TODAY_LOCAL.minus({ days: 120 }).toJSDate(),
                },
              ],
            }),
          }),
        }),
      };
    });

    t.mock.method(SalesInvoiceItemModel, "aggregate", async (pipeline) => {
      capturedPipelines.sales = pipeline;
      // Return 90 days of steady net demand = 2 strips/day (after subtracting returns)
      return Array.from({ length: 90 }, (_, d) => ({
        _id: {
          branchId,
          medicineId: medId,
          day: TODAY_LOCAL.minus({ days: d }).toISODate(),
        },
        netQty: 2,
        earliestSoldAt: TODAY_LOCAL.minus({ days: d }).toJSDate(),
      }));
    });

    t.mock.method(StockBatchModel, "aggregate", async (pipeline) => {
      capturedPipelines.batches = pipeline;
      // 10 sellable strips (expired batches excluded by pipeline)
      return [{ _id: { branchId, medicineId: medId }, sellableQty: 10 }];
    });

    t.mock.method(StockTransferModel, "aggregate", async (pipeline) => {
      capturedPipelines.transfers = pipeline;
      // 20 strips in an approved incoming transfer
      return [{ _id: { branchId, medicineId: medId }, incomingQty: 20 }];
    });

    t.mock.method(StockForecastModel, "find", () => ({
      select: () => ({ lean: async () => [] }),
    }));

    t.mock.method(TenantMedicineSettingModel, "find", () => ({
      select: () => ({ lean: async () => [] }),
    }));

    t.mock.method(StockForecastModel, "bulkWrite", async (ops) => {
      forecastOps = ops;
      return { ok: 1 };
    });

    t.mock.method(PharmacyStockModel, "bulkWrite", async (ops) => {
      stockOps = ops;
      return { ok: 1 };
    });

    t.mock.method(StaffPharmacyModel, "find", () => ({
      select: () => ({ lean: async () => [{ staffId }] }),
    }));

    t.mock.method(UserModel, "find", () => ({
      select: () => ({ lean: async () => [{ _id: staffId }] }),
    }));

    t.mock.method(NotificationSettingModel, "findOne", () => ({
      lean: async () => ({ lowStockAlerts: true }),
    }));

    t.mock.method(NotificationModel, "updateMany", async () => ({ modifiedCount: 0 }));
    t.mock.method(NotificationModel, "create", async (doc) => {
      createdNotifications.push(doc);
      return doc;
    });

    const result = await recalculateForecastsForOwner(ownerId, {
      branchId,
      medicineIds: [medId],
      now: NOW,
      notify: true,
    });

    // 1. Verify tenant & branch isolation on all batched queries
    assert.equal(String(capturedPipelines.stockFilter.ownerId), String(ownerId));
    assert.equal(String(capturedPipelines.stockFilter.branchId), String(branchId));

    // 2. Verify sales pipeline excludes cancelled sales & failed/cancelled deliveries and subtracts returns
    const invFilterStage = capturedPipelines.sales.find(
      (s) => s.$match && s.$match["inv.status"],
    );
    assert.deepEqual(invFilterStage.$match["inv.status"], {
      $ne: SaleStatusEnum.CANCELLED,
    });
    assert.deepEqual(invFilterStage.$match["inv.deliveryStatus"], {
      $nin: ["cancelled", "failed"],
    });
    const groupStage = capturedPipelines.sales.find((s) => s.$group);
    assert.ok(
      JSON.stringify(groupStage.$group.netQty).includes("returnedQuantity"),
      "Sales aggregation must subtract returnedQuantity",
    );

    // 3. Verify batch pipeline excludes expired & inactive batches
    const batchMatch = capturedPipelines.batches[0].$match;
    assert.equal(batchMatch.status, "active");
    assert.ok(batchMatch.expiryDate.$gt instanceof Date);

    // 4. Verify transfer pipeline counts ONLY approved/in-transit/partially-received incoming stock transfers
    const transferMatch = capturedPipelines.transfers[0].$match;
    assert.deepEqual(transferMatch.status, {
      $in: [
        TransferStatusEnum.APPROVED,
        TransferStatusEnum.IN_TRANSIT,
        TransferStatusEnum.PARTIALLY_RECEIVED,
      ],
    });
    assert.equal(String(transferMatch.destinationBranchId), String(branchId));

    // 5. 10 strips / 2 strips/day = 5 days -> CRITICAL; stockStatus synced to LOW_STOCK
    assert.equal(result.updated, 1);
    assert.equal(result.notified, 1);
    assert.equal(forecastOps.length, 1);
    const saved = forecastOps[0].updateOne.update.$set;
    assert.equal(saved.alertLevel, ForecastAlertLevelEnum.CRITICAL);
    assert.equal(saved.predictedDaysRemaining, 5);
    assert.equal(saved.confirmedIncomingStock, 20);
    assert.equal(saved.stale, false);

    assert.equal(stockOps.length, 1);
    assert.equal(stockOps[0].updateOne.update.$set.stockStatus, StockStatusEnum.LOW_STOCK);

    // 6. Both Owner and branch-authorized staff receive independent notifications
    assert.equal(createdNotifications.length, 2);
    const recipientIds = createdNotifications.map((n) => String(n.userId)).sort();
    assert.deepEqual(recipientIds, [String(ownerId), String(staffId)].sort());
    assert.notEqual(
      createdNotifications[0].alertKey,
      createdNotifications[1].alertKey,
    );
  });

  it("10. scheduleForecastRecalculation marks stale before recalculating and never throws on DB failure", async (t) => {
    const ownerId = new mongoose.Types.ObjectId();
    const branchId = new mongoose.Types.ObjectId();
    const medId = new mongoose.Types.ObjectId();

    const staleCalls = [];
    const errUpdates = [];

    t.mock.method(SubscriptionModel, "findOne", () => ({
      sort: () => ({
        lean: async () => ({
          ownerId,
          status: "active",
          expiresAt: new Date(Date.now() + 30 * 86_400_000),
          planSnapshot: { features: { inventoryForecasting: true } },
        }),
      }),
    }));
    t.mock.method(StockForecastModel, "bulkWrite", async (ops) => {
      staleCalls.push(ops);
      return { ok: 1 };
    });
    t.mock.method(SettingModel, "findOne", () => {
      throw new Error("Simulated transient DB failure");
    });
    t.mock.method(StockForecastModel, "updateMany", async (filter, update) => {
      errUpdates.push({ filter, update });
      return { modifiedCount: 1 };
    });
    t.mock.method(console, "error", () => {});

    // Must resolve cleanly without throwing so core sales/purchases never abort
    await assert.doesNotReject(async () => {
      await scheduleForecastRecalculation({
        ownerId,
        pairs: [
          { branchId, medicineId: medId },
          { branchId, medicineId: medId }, // duplicate pair should be deduped
        ],
      });
    });

    assert.equal(staleCalls.length, 1);
    assert.equal(staleCalls[0].length, 1, "Duplicate pairs should be deduplicated");
    assert.equal(staleCalls[0][0].updateOne.update.$set.stale, true);
    assert.equal(errUpdates.length, 1);
    assert.equal(errUpdates[0].update.$set.stale, true);
    assert.match(errUpdates[0].update.$set.lastError, /Simulated transient DB failure/);
  });
});
