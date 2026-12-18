import { DateTime } from "luxon";
import {
  ActivityActionEnum,
  BatchStatusEnum,
  ForecastAlertLevelEnum,
  RoleEnum,
  SaleStatusEnum,
  TransferStatusEnum,
  UserStatusEnum,
  BRANCH_SCOPED_ROLES,
} from "../../common/enum/index.js";
import { NotFoundException } from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import {
  dispatchPredictiveStockAlerts,
  resolvePredictiveStockAlerts,
} from "../../common/services/notification.service.js";
import {
  buildMeta,
  escapeRegex,
  parsePagination,
  toObjectId,
} from "../../common/utils/index.js";
import { BUSINESS_TIMEZONE } from "../../config.js";
import {
  MedicineModel,
  PharmacyModel,
  PharmacyStockModel,
  SalesInvoiceItemModel,
  StaffPharmacyModel,
  StockBatchModel,
  StockForecastModel,
  StockTransferModel,
  TenantMedicineSettingModel,
  UserModel,
} from "../../DB/models/index.js";
import {
  allowedBranchFilter,
  assertBranchAccess,
} from "../../middleware/authorization.middleware.js";
import {
  evaluateSubscriptionFeatureAccess,
  getLatestTenantSubscription,
} from "../../middleware/subscription.middleware.js";
import { decomposeStockUnits } from "../medicine/packaging.util.js";
import { getTenantSettings } from "../settings/settings.service.js";
import {
  computeMedicineForecast,
  evaluateAlertTransition,
  normalizeForecastConfig,
} from "./forecasting.calc.js";

const pairKey = (branchId, medicineId) =>
  `${String(branchId)}:${String(medicineId)}`;

/**
 * Checks whether a pharmacy tenant's active subscription includes `inventoryForecasting` (Layer 1).
 * Preserves existing forecast data & settings when disabled (never resets or deletes them).
 */
export const isInventoryForecastingEnabledForOwner = async (ownerId) => {
  const subscription = await getLatestTenantSubscription(ownerId);
  const decision = evaluateSubscriptionFeatureAccess({
    subscription,
    feature: "inventoryForecasting",
    write: false,
    role: RoleEnum.OWNER,
  });
  return decision.allowed;
};

const startOfTodayUtc = (timezone = BUSINESS_TIMEZONE, now = new Date()) =>
  DateTime.fromJSDate(new Date(now), { zone: timezone }).startOf("day").toJSDate();

/**
 * Finds the Pharmacy Owner + all active branch-assigned employees explicitly
 * authorized with `permissions.canViewStockAlerts: true`.
 */
export const resolveForecastAlertRecipients = async (ownerId, branchId) => {
  const oid = toObjectId(ownerId);
  const bid = toObjectId(branchId);
  const recipients = [String(oid)];

  const assignments = await StaffPharmacyModel.find({
    ownerId: oid,
    branchId: bid,
  })
    .select("staffId")
    .lean();

  if (assignments.length) {
    const staffIds = assignments.map((a) => a.staffId);
    const authorizedStaff = await UserModel.find({
      _id: { $in: staffIds },
      ownerId: oid,
      role: { $in: BRANCH_SCOPED_ROLES },
      status: UserStatusEnum.ACTIVE,
      "permissions.canViewStockAlerts": true,
    })
      .select("_id")
      .lean();
    for (const st of authorizedStaff) {
      recipients.push(String(st._id));
    }
  }

  return [...new Set(recipients)];
};

/**
 * Runs 3 batched MongoDB aggregations for a tenant (optionally scoped to a
 * single branch or subset of medicineIds) — ZERO N+1 queries.
 */
const loadBatchedForecastInputs = async ({
  ownerId,
  branchId = null,
  medicineIds = null,
  maxAnalysisDays = 180,
  timezone = BUSINESS_TIMEZONE,
  now = new Date(),
}) => {
  const oid = toObjectId(ownerId);
  const bid = branchId ? toObjectId(branchId) : null;
  const medOids =
    Array.isArray(medicineIds) && medicineIds.length
      ? medicineIds.map((m) => toObjectId(m))
      : null;

  const todayLocal = DateTime.fromJSDate(new Date(now), {
    zone: timezone,
  }).startOf("day");
  const windowStart = todayLocal
    .minus({ days: Math.max(90, maxAnalysisDays) - 1 })
    .toJSDate();
  const todayStart = startOfTodayUtc(timezone, now);

  const stockFilter = { ownerId: oid };
  if (bid) stockFilter.branchId = bid;
  if (medOids) stockFilter.medicineId = { $in: medOids };

  const salesMatch = { ownerId: oid, soldAt: { $gte: windowStart } };
  if (bid) salesMatch.branchId = bid;
  if (medOids) salesMatch.medicineId = { $in: medOids };

  const batchMatch = {
    ownerId: oid,
    status: BatchStatusEnum.ACTIVE,
    remainingQuantity: { $gt: 0 },
    expiryDate: { $gt: todayStart },
  };
  if (bid) batchMatch.branchId = bid;
  if (medOids) batchMatch.medicineId = { $in: medOids };

  // ONLY approved / in-transit / partially-received incoming stock transfers count as confirmed incoming stock.
  // Draft, requested, rejected, cancelled, or unapproved purchases are NEVER included!
  const transferMatch = {
    ownerId: oid,
    status: {
      $in: [
        TransferStatusEnum.APPROVED,
        TransferStatusEnum.IN_TRANSIT,
        TransferStatusEnum.PARTIALLY_RECEIVED,
      ],
    },
  };
  if (bid) transferMatch.destinationBranchId = bid;

  const [
    stockRows,
    salesAgg,
    sellableAgg,
    incomingTransferAgg,
    existingForecasts,
    tenantMedSettings,
  ] = await Promise.all([
    PharmacyStockModel.find(stockFilter)
      .select(
        "_id branchId medicineId availableQuantity stockStatus createdAt lastSoldAt",
      )
      .populate("branchId", "name")
      .populate(
        "medicineId",
        "brandName brandNameAr genericName barcode dosageForm concentration isStripBased stripsPerPack packagingType createdAt",
      )
      .lean(),
    SalesInvoiceItemModel.aggregate([
      { $match: salesMatch },
      {
        $lookup: {
          from: "sales_invoices",
          localField: "salesInvoiceId",
          foreignField: "_id",
          as: "inv",
        },
      },
      { $unwind: "$inv" },
      {
        $match: {
          "inv.status": { $ne: SaleStatusEnum.CANCELLED },
          "inv.deliveryStatus": { $nin: ["cancelled", "failed"] },
        },
      },
      {
        $group: {
          _id: {
            branchId: "$branchId",
            medicineId: "$medicineId",
            day: {
              $dateToString: {
                format: "%Y-%m-%d",
                date: "$soldAt",
                timezone,
              },
            },
          },
          netQty: {
            $sum: {
              $max: [
                0,
                {
                  $subtract: [
                    "$quantity",
                    { $ifNull: ["$returnedQuantity", 0] },
                  ],
                },
              ],
            },
          },
          earliestSoldAt: { $min: "$soldAt" },
        },
      },
    ]),
    StockBatchModel.aggregate([
      { $match: batchMatch },
      {
        $group: {
          _id: { branchId: "$branchId", medicineId: "$medicineId" },
          sellableQty: { $sum: "$remainingQuantity" },
        },
      },
    ]),
    StockTransferModel.aggregate([
      { $match: transferMatch },
      { $unwind: "$items" },
      ...(medOids
        ? [{ $match: { "items.medicineId": { $in: medOids } } }]
        : []),
      {
        $group: {
          _id: {
            branchId: "$destinationBranchId",
            medicineId: "$items.medicineId",
          },
          incomingQty: {
            $sum: {
              $max: [
                0,
                {
                  $subtract: [
                    { $ifNull: ["$items.dispatchedQuantity", "$items.quantity"] },
                    { $ifNull: ["$items.receivedQuantity", 0] },
                  ],
                },
              ],
            },
          },
        },
      },
    ]),
    StockForecastModel.find(stockFilter)
      .select("branchId medicineId lastNotifiedAlertLevel lastNotifiedAt")
      .lean(),
    TenantMedicineSettingModel.find({
      ownerId: oid,
      ...(medOids ? { medicineId: { $in: medOids } } : {}),
    })
      .select("medicineId forecasting")
      .lean(),
  ]);

  const salesByPair = new Map();
  const earliestSaleByPair = new Map();
  for (const row of salesAgg) {
    const k = pairKey(row._id.branchId, row._id.medicineId);
    if (!salesByPair.has(k)) salesByPair.set(k, new Map());
    salesByPair.get(k).set(row._id.day, row.netQty);
    const prevEarliest = earliestSaleByPair.get(k);
    if (!prevEarliest || row.earliestSoldAt < prevEarliest) {
      earliestSaleByPair.set(k, row.earliestSoldAt);
    }
  }

  const sellableByPair = new Map(
    sellableAgg.map((r) => [
      pairKey(r._id.branchId, r._id.medicineId),
      r.sellableQty,
    ]),
  );

  const incomingByPair = new Map(
    incomingTransferAgg.map((r) => [
      pairKey(r._id.branchId, r._id.medicineId),
      r.incomingQty,
    ]),
  );

  const prevForecastByPair = new Map(
    existingForecasts.map((f) => [pairKey(f.branchId, f.medicineId), f]),
  );

  const medSettingsByMedId = new Map(
    tenantMedSettings.map((s) => [String(s.medicineId), s.forecasting || {}]),
  );

  return {
    stockRows,
    salesByPair,
    earliestSaleByPair,
    sellableByPair,
    incomingByPair,
    prevForecastByPair,
    medSettingsByMedId,
  };
};

/**
 * Recalculates and persists forecasts for a tenant (all SKUs, or filtered to a
 * branch / medicineIds subset), updates `PharmacyStockModel.stockStatus` as the
 * single source of truth, and dispatches per-recipient state-transition alerts.
 */
export const recalculateForecastsForOwner = async (
  ownerId,
  {
    branchId = null,
    medicineIds = null,
    now = new Date(),
    notify = true,
    skipEntitlementCheck = false,
  } = {},
) => {
  const oid = toObjectId(ownerId);
  if (!skipEntitlementCheck) {
    const entitled = await isInventoryForecastingEnabledForOwner(oid);
    if (!entitled) {
      return {
        updated: 0,
        notified: 0,
        resolved: 0,
        skippedReason: "feature_disabled",
      };
    }
  }
  const settings = await getTenantSettings(oid);
  const timezone = settings?.timezone || BUSINESS_TIMEZONE;
  const tenantForecasting = settings?.forecasting || {};

  // Determine widest analysis window needed across tenant & medicine overrides
  const maxPeriod = Math.max(
    tenantForecasting.analysisPeriodDays ?? 90,
    180,
  );

  const {
    stockRows,
    salesByPair,
    earliestSaleByPair,
    sellableByPair,
    incomingByPair,
    prevForecastByPair,
    medSettingsByMedId,
  } = await loadBatchedForecastInputs({
    ownerId: oid,
    branchId,
    medicineIds,
    maxAnalysisDays: maxPeriod,
    timezone,
    now,
  });

  if (!stockRows.length) {
    return { updated: 0, notified: 0, resolved: 0 };
  }

  const forecastBulkOps = [];
  const stockStatusBulkOps = [];
  const transitionJobs = [];
  const recipientsCache = new Map();

  for (const row of stockRows) {
    const bId = row.branchId?._id ?? row.branchId;
    const mId = row.medicineId?._id ?? row.medicineId;
    if (!bId || !mId) continue;

    const k = pairKey(bId, mId);
    const med = row.medicineId?.brandName ? row.medicineId : null;
    const branchName = row.branchId?.name || "";
    const medicineForecasting = medSettingsByMedId.get(String(mId)) || {};

    const sellableQty = sellableByPair.get(k) ?? 0;
    const incomingQty = incomingByPair.get(k) ?? 0;
    const dailyMap = salesByPair.get(k) ?? new Map();
    const earliestSale = earliestSaleByPair.get(k) ?? null;

    const candidateDates = [row.createdAt, earliestSale].filter(Boolean);
    const firstObservedAt = candidateDates.length
      ? new Date(Math.min(...candidateDates.map((d) => new Date(d).getTime())))
      : null;

    const calc = computeMedicineForecast({
      availableSellableStock: sellableQty,
      confirmedIncomingStock: incomingQty,
      dailyNetSalesByKey: dailyMap,
      firstObservedAt,
      isStripBased: Boolean(med?.isStripBased),
      stripsPerPack: med?.isStripBased ? Math.max(2, med?.stripsPerPack ?? 2) : 1,
      tenantForecasting,
      medicineForecasting,
      timezone,
      now,
    });

    const prev = prevForecastByPair.get(k);
    const transition = evaluateAlertTransition({
      prevNotifiedAlertLevel: prev?.lastNotifiedAlertLevel ?? null,
      newAlertLevel: calc.alertLevel,
      alertsEnabled: calc.alertsEnabled,
    });

    const { dailySeries: _omitSeries, stockStatus, ...persistedFields } = calc;

    forecastBulkOps.push({
      updateOne: {
        filter: { ownerId: oid, branchId: bId, medicineId: mId },
        update: {
          $set: {
            ...persistedFields,
            lastNotifiedAlertLevel: transition.nextLastNotifiedAlertLevel,
            ...(transition.shouldNotify ? { lastNotifiedAt: now } : {}),
            calculatedAt: now,
            stale: false,
            lastError: null,
          },
          $setOnInsert: {
            ownerId: oid,
            branchId: bId,
            medicineId: mId,
          },
        },
        upsert: true,
      },
    });

    if (row.stockStatus !== stockStatus) {
      stockStatusBulkOps.push({
        updateOne: {
          filter: { _id: row._id },
          update: { $set: { stockStatus } },
        },
      });
    }

    if (notify && (transition.shouldNotify || transition.shouldResolve)) {
      transitionJobs.push({
        branchId: bId,
        branchName,
        medicineId: mId,
        brandName: med?.brandName || "Medicine",
        brandNameAr: med?.brandNameAr || med?.brandName || "دواء",
        calc,
        transition,
      });
    }
  }

  if (forecastBulkOps.length) {
    await StockForecastModel.bulkWrite(forecastBulkOps, { ordered: false });
  }
  if (stockStatusBulkOps.length) {
    await PharmacyStockModel.bulkWrite(stockStatusBulkOps, { ordered: false });
  }

  let notified = 0;
  let resolved = 0;

  for (const job of transitionJobs) {
    const bKey = String(job.branchId);
    if (!recipientsCache.has(bKey)) {
      recipientsCache.set(
        bKey,
        await resolveForecastAlertRecipients(oid, job.branchId),
      );
    }
    const recipientUserIds = recipientsCache.get(bKey);

    if (job.transition.shouldNotify) {
      await dispatchPredictiveStockAlerts({
        ownerId: oid,
        recipientUserIds,
        branchId: job.branchId,
        branchName: job.branchName,
        medicineId: job.medicineId,
        brandName: job.brandName,
        brandNameAr: job.brandNameAr,
        alertLevel: job.calc.alertLevel,
        severity: job.transition.severity,
        availableSellableStock: job.calc.availableSellableStock,
        avgDailySales: job.calc.avgDailySales,
        avgMonthlySales: job.calc.avgMonthlySales,
        forecastedDailyDemand: job.calc.forecastedDailyDemand,
        predictedDaysRemaining: job.calc.predictedDaysRemaining,
        predictedStockoutDate: job.calc.predictedStockoutDate,
        suggestedReorderUnits: job.calc.suggestedReorderUnits,
        isStripBased: job.calc.isStripBased,
        stripsPerPack: job.calc.stripsPerPackSnapshot,
        timezone,
      });
      notified += 1;
    } else if (job.transition.shouldResolve) {
      await resolvePredictiveStockAlerts({
        ownerId: oid,
        branchId: job.branchId,
        medicineId: job.medicineId,
      });
      resolved += 1;
    }
  }

  return { updated: forecastBulkOps.length, notified, resolved };
};

/**
 * Non-blocking post-transaction trigger:
 * 1. Marks affected `(branchId, medicineId)` pairs as `stale: true` so failures
 *    are guaranteed to be recovered by the periodic stale-recovery worker.
 * 2. Recalculates affected pairs immediately without ever throwing or blocking
 *    core sales, purchases, returns, transfers, or adjustments.
 */
export const scheduleForecastRecalculation = async ({
  ownerId,
  pairs = [],
}) => {
  try {
    if (!ownerId || !pairs.length) return;
    const oid = toObjectId(ownerId);

    // Deduplicate pairs and group by branchId
    const byBranch = new Map();
    const staleOps = [];
    const seen = new Set();

    for (const p of pairs) {
      if (!p?.branchId || !p?.medicineId) continue;
      const k = pairKey(p.branchId, p.medicineId);
      if (seen.has(k)) continue;
      seen.add(k);

      const bid = toObjectId(p.branchId);
      const mid = toObjectId(p.medicineId);
      const bKey = String(bid);
      if (!byBranch.has(bKey)) byBranch.set(bKey, { branchId: bid, medicineIds: [] });
      byBranch.get(bKey).medicineIds.push(mid);

      staleOps.push({
        updateOne: {
          filter: { ownerId: oid, branchId: bid, medicineId: mid },
          update: {
            $set: { stale: true },
            $setOnInsert: {
              ownerId: oid,
              branchId: bid,
              medicineId: mid,
              calculatedAt: new Date(0),
            },
          },
          upsert: true,
        },
      });
    }

    if (!staleOps.length) return;
    await StockForecastModel.bulkWrite(staleOps, { ordered: false }).catch(
      () => {},
    );

    for (const { branchId, medicineIds } of byBranch.values()) {
      try {
        await recalculateForecastsForOwner(oid, { branchId, medicineIds });
      } catch (err) {
        console.error("Targeted forecast recalculation failed (will retry via stale recovery):", err.message);
        await StockForecastModel.updateMany(
          { ownerId: oid, branchId, medicineId: { $in: medicineIds } },
          { $set: { stale: true, lastError: String(err.message).slice(0, 480) } },
        ).catch(() => {});
      }
    }
  } catch (err) {
    console.error("scheduleForecastRecalculation error:", err.message);
  }
};

/**
 * Recovers any forecasts left `stale: true` after transient errors or restarts.
 */
export const recoverStaleForecasts = async () => {
  const staleDocs = await StockForecastModel.find({ stale: true })
    .select("ownerId branchId medicineId")
    .limit(500)
    .lean();
  if (!staleDocs.length) return { recovered: 0 };

  const grouped = new Map();
  for (const d of staleDocs) {
    const k = `${String(d.ownerId)}:${String(d.branchId)}`;
    if (!grouped.has(k)) {
      grouped.set(k, {
        ownerId: d.ownerId,
        branchId: d.branchId,
        medicineIds: [],
      });
    }
    grouped.get(k).medicineIds.push(d.medicineId);
  }

  let recovered = 0;
  for (const group of grouped.values()) {
    try {
      const res = await recalculateForecastsForOwner(group.ownerId, {
        branchId: group.branchId,
        medicineIds: group.medicineIds,
      });
      recovered += res.updated;
    } catch (err) {
      console.error("recoverStaleForecasts batch failed:", err.message);
    }
  }
  return { recovered };
};

/**
 * Periodic full refresh across all tenants (called every 6 hours by scheduler)
 * so passing calendar days and newly expired FEFO batches stay accurate.
 */
export const runScheduledForecastRefresh = async () => {
  const owners = await UserModel.find({
    role: RoleEnum.OWNER,
    status: UserStatusEnum.ACTIVE,
  })
    .select("_id")
    .lean();

  let totalUpdated = 0;
  for (const owner of owners) {
    try {
      const res = await recalculateForecastsForOwner(owner._id);
      totalUpdated += res.updated;
    } catch (err) {
      console.error(`Scheduled forecast refresh failed for owner ${owner._id}:`, err.message);
    }
  }
  return { ownersProcessed: owners.length, totalUpdated };
};

const serializeForecastRow = (doc) => {
  const med = doc.medicineId?.brandName ? doc.medicineId : null;
  const branch = doc.branchId?.name ? doc.branchId : null;
  const isStripBased = Boolean(doc.isStripBased ?? med?.isStripBased);
  const stripsPerPack = isStripBased
    ? Math.max(2, doc.stripsPerPackSnapshot ?? med?.stripsPerPack ?? 2)
    : 1;
  const breakdown = decomposeStockUnits(
    doc.availableSellableStock ?? 0,
    stripsPerPack,
    isStripBased,
  );

  return {
    _id: doc._id,
    branchId: branch?._id ?? doc.branchId,
    branch: branch ? { _id: branch._id, name: branch.name } : undefined,
    medicineId: med?._id ?? doc.medicineId,
    medicine: med
      ? {
          _id: med._id,
          brandName: med.brandName,
          brandNameAr: med.brandNameAr ?? null,
          genericName: med.genericName ?? null,
          barcode: med.barcode ?? null,
          dosageForm: med.dosageForm ?? null,
          concentration: med.concentration ?? null,
          unitOfMeasurement: med.unitOfMeasurement ?? "box",
          isStripBased,
          stripsPerPack,
        }
      : undefined,
    availableSellableStock: doc.availableSellableStock ?? 0,
    availableCompletePacks: breakdown.completePacks,
    availableLooseStrips: breakdown.looseStrips,
    confirmedIncomingStock: doc.confirmedIncomingStock ?? 0,
    isStripBased,
    stripsPerPack,
    analysisPeriodDays: doc.analysisPeriodDays ?? 90,
    observationAgeDays: doc.observationAgeDays ?? 0,
    activeSaleDays: doc.activeSaleDays ?? 0,
    rawNetSoldQty: doc.rawNetSoldQty ?? 0,
    adjustedNetSoldQty: doc.adjustedNetSoldQty ?? 0,
    outliersCappedCount: doc.outliersCappedCount ?? 0,
    avgDailySales: doc.avgDailySales ?? 0,
    avgMonthlySales: doc.avgMonthlySales ?? 0,
    forecastedDailyDemand: doc.forecastedDailyDemand ?? 0,
    bucketRates: doc.bucketRates ?? null,
    predictedDaysRemaining: doc.predictedDaysRemaining ?? null,
    predictedStockoutDate: doc.predictedStockoutDate ?? null,
    urgencyRank: doc.urgencyRank ?? 4,
    dataQuality: doc.dataQuality,
    alertLevel: doc.alertLevel,
    alertsEnabled: doc.alertsEnabled !== false,
    reorderPointUnits: doc.reorderPointUnits ?? 0,
    safetyStockUnits: doc.safetyStockUnits ?? 0,
    targetStockUnits: doc.targetStockUnits ?? 0,
    suggestedReorderUnits: doc.suggestedReorderUnits ?? 0,
    suggestedReorderPacks: doc.suggestedReorderPacks ?? 0,
    effectiveLeadTimeDays: doc.effectiveLeadTimeDays ?? 7,
    leadTimeApproximate: Boolean(doc.leadTimeApproximate),
    safetyStockDays: doc.safetyStockDays ?? 7,
    desiredCoverageDays: doc.desiredCoverageDays ?? 30,
    calculatedAt: doc.calculatedAt,
    stale: Boolean(doc.stale),
  };
};

/**
 * Ensures a tenant has initial forecast records if none exist yet (lazy bootstrap
 * on first access for existing tenants before the migration script is run).
 */
const ensureTenantForecastsBootstrapped = async (ownerId) => {
  const oid = toObjectId(ownerId);
  const [forecastCount, stockCount] = await Promise.all([
    StockForecastModel.estimatedDocumentCount
      ? StockForecastModel.countDocuments({ ownerId: oid }).limit(1)
      : 0,
    PharmacyStockModel.countDocuments({ ownerId: oid }).limit(1),
  ]);
  if (forecastCount === 0 && stockCount > 0) {
    await recalculateForecastsForOwner(oid, { notify: false });
  }
};

export const listForecasts = async (query, user) => {
  await ensureTenantForecastsBootstrapped(user.ownerId);

  const p = parsePagination(query, {
    sortable: ["urgencyRank", "predictedDaysRemaining", "avgDailySales", "availableSellableStock"],
    defaultSort: "urgencyRank:asc",
    maxLimit: 100,
  });

  const filter = { ownerId: toObjectId(user.ownerId) };
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) {
    if (typeof branchScope === "object" && Array.isArray(branchScope.$in)) {
      filter.branchId = { $in: branchScope.$in.map(toObjectId) };
    } else if (Array.isArray(branchScope)) {
      filter.branchId = { $in: branchScope.map(toObjectId) };
    } else {
      filter.branchId = toObjectId(branchScope);
    }
  }

  if (query.alertLevel) {
    filter.alertLevel = query.alertLevel;
  } else if (query.alertsOnly === "true") {
    filter.alertLevel = {
      $in: [
        ForecastAlertLevelEnum.OUT_OF_STOCK,
        ForecastAlertLevelEnum.CRITICAL,
        ForecastAlertLevelEnum.WARNING,
        ForecastAlertLevelEnum.APPROACHING_LOW,
      ],
    };
  }

  if (query.dataQuality) {
    filter.dataQuality = query.dataQuality;
  }
  if (query.needsReorder === "true") {
    filter.suggestedReorderUnits = { $gt: 0 };
  }

  if (query.search?.trim()) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i");
    const matchingMeds = await MedicineModel.find({
      $and: [
        {
          $or: [
            { scope: "global", ownerId: null },
            { scope: "tenant", ownerId: toObjectId(user.ownerId) },
          ],
        },
        {
          $or: [
            { brandName: rx },
            { brandNameAr: rx },
            { genericName: rx },
            { barcode: rx },
          ],
        },
      ],
    })
      .select("_id")
      .limit(200)
      .lean();
    filter.medicineId = { $in: matchingMeds.map((m) => m._id) };
  }

  let sortSpec = { urgencyRank: 1, predictedDaysRemaining: 1, avgDailySales: -1 };
  if (query.sortBy === "daysRemaining") {
    sortSpec = { urgencyRank: 1, predictedDaysRemaining: 1 };
  } else if (query.sortBy === "avgDailySales") {
    sortSpec = { avgDailySales: -1, urgencyRank: 1 };
  } else if (query.sortBy === "stock") {
    sortSpec = { availableSellableStock: 1, urgencyRank: 1 };
  } else if (query.sortBy === "reorder") {
    sortSpec = { suggestedReorderUnits: -1, urgencyRank: 1 };
  }

  const [rows, total] = await Promise.all([
    StockForecastModel.find(filter)
      .sort(sortSpec)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate(
        "medicineId",
        "brandName brandNameAr genericName barcode dosageForm concentration unitOfMeasurement isStripBased stripsPerPack",
      )
      .lean(),
    StockForecastModel.countDocuments(filter),
  ]);

  return {
    count: rows.length,
    data: rows.map(serializeForecastRow),
    meta: buildMeta({ ...p, total }),
  };
};

export const getForecastSummary = async (query, user) => {
  await ensureTenantForecastsBootstrapped(user.ownerId);

  const match = { ownerId: toObjectId(user.ownerId) };
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) {
    if (typeof branchScope === "object" && Array.isArray(branchScope.$in)) {
      match.branchId = { $in: branchScope.$in.map(toObjectId) };
    } else if (Array.isArray(branchScope)) {
      match.branchId = { $in: branchScope.map(toObjectId) };
    } else {
      match.branchId = toObjectId(branchScope);
    }
  }

  const [byAlert, byQuality, reorderAgg, latestDoc] = await Promise.all([
    StockForecastModel.aggregate([
      { $match: match },
      { $group: { _id: "$alertLevel", count: { $sum: 1 } } },
    ]),
    StockForecastModel.aggregate([
      { $match: match },
      { $group: { _id: "$dataQuality", count: { $sum: 1 } } },
    ]),
    StockForecastModel.aggregate([
      { $match: { ...match, suggestedReorderUnits: { $gt: 0 } } },
      { $group: { _id: null, count: { $sum: 1 } } },
    ]),
    StockForecastModel.findOne(match)
      .sort({ calculatedAt: -1 })
      .select("calculatedAt")
      .lean(),
  ]);

  const aMap = Object.fromEntries(byAlert.map((r) => [r._id, r.count]));
  const qMap = Object.fromEntries(byQuality.map((r) => [r._id, r.count]));

  const outOfStock = aMap[ForecastAlertLevelEnum.OUT_OF_STOCK] ?? 0;
  const critical = aMap[ForecastAlertLevelEnum.CRITICAL] ?? 0;
  const warning = aMap[ForecastAlertLevelEnum.WARNING] ?? 0;
  const approachingLow = aMap[ForecastAlertLevelEnum.APPROACHING_LOW] ?? 0;
  const normal = aMap[ForecastAlertLevelEnum.NORMAL] ?? 0;

  return {
    counts: {
      outOfStock,
      critical,
      warning,
      approachingLow,
      normal,
      totalAlerts: outOfStock + critical + warning + approachingLow,
      insufficientData: qMap.insufficient_data ?? 0,
      noDemand: qMap.no_demand ?? 0,
      needsReorder: reorderAgg[0]?.count ?? 0,
    },
    lastCalculatedAt: latestDoc?.calculatedAt ?? null,
  };
};

export const getMedicineForecastDetail = async (branchId, medicineId, user) => {
  await assertBranchAccess(user, branchId, { requireActive: false });
  const oid = toObjectId(user.ownerId);
  const bid = toObjectId(branchId);
  const mid = toObjectId(medicineId);

  const [settings, med, branch, stockRow, tenantMedSetting] = await Promise.all([
    getTenantSettings(oid),
    MedicineModel.findOne({
      _id: mid,
      $or: [
        { scope: "global", ownerId: null },
        { scope: "tenant", ownerId: oid },
      ],
    })
      .select(
        "brandName brandNameAr genericName barcode dosageForm concentration unitOfMeasurement isStripBased stripsPerPack createdAt",
      )
      .lean(),
    PharmacyModel.findOne({ _id: bid, ownerId: oid }).select("name").lean(),
    PharmacyStockModel.findOne({ ownerId: oid, branchId: bid, medicineId: mid }).lean(),
    TenantMedicineSettingModel.findOne({ ownerId: oid, medicineId: mid })
      .select("forecasting")
      .lean(),
  ]);

  if (!med) throw NotFoundException({ message: "Medicine not found" });
  if (!branch) throw NotFoundException({ message: "Branch not found" });

  const timezone = settings?.timezone || BUSINESS_TIMEZONE;
  const tenantForecasting = settings?.forecasting || {};
  const medicineForecasting = tenantMedSetting?.forecasting || {};
  const cfg = normalizeForecastConfig(tenantForecasting, medicineForecasting);

  const {
    salesByPair,
    earliestSaleByPair,
    sellableByPair,
    incomingByPair,
  } = await loadBatchedForecastInputs({
    ownerId: oid,
    branchId: bid,
    medicineIds: [mid],
    maxAnalysisDays: cfg.analysisPeriodDays,
    timezone,
  });

  const k = pairKey(bid, mid);
  const earliestSale = earliestSaleByPair.get(k) ?? null;
  const candidateDates = [stockRow?.createdAt, earliestSale].filter(Boolean);
  const firstObservedAt = candidateDates.length
    ? new Date(Math.min(...candidateDates.map((d) => new Date(d).getTime())))
    : null;

  const calc = computeMedicineForecast({
    availableSellableStock: sellableByPair.get(k) ?? 0,
    confirmedIncomingStock: incomingByPair.get(k) ?? 0,
    dailyNetSalesByKey: salesByPair.get(k) ?? new Map(),
    firstObservedAt,
    isStripBased: Boolean(med.isStripBased),
    stripsPerPack: med.isStripBased ? Math.max(2, med.stripsPerPack ?? 2) : 1,
    tenantForecasting,
    medicineForecasting,
    timezone,
  });

  // Aggregate daily series into clean weekly trend buckets for chart display
  const weeklyTrend = [];
  for (let i = 0; i < calc.dailySeries.length; i += 7) {
    const chunk = calc.dailySeries.slice(i, i + 7);
    if (!chunk.length) continue;
    weeklyTrend.push({
      weekStart: chunk[0].dayKey,
      weekEnd: chunk[chunk.length - 1].dayKey,
      rawQty: chunk.reduce((acc, d) => acc + d.netQty, 0),
      adjustedQty: chunk.reduce((acc, d) => acc + d.adjustedQty, 0),
    });
  }

  // Active FEFO sellable batches & expired batches for full transparency
  const todayStart = startOfTodayUtc(timezone);
  const batches = await StockBatchModel.find({
    ownerId: oid,
    branchId: bid,
    medicineId: mid,
    remainingQuantity: { $gt: 0 },
  })
    .sort({ expiryDate: 1 })
    .select("batchNumber remainingQuantity expiryDate status")
    .lean();

  const cachedDoc = await StockForecastModel.findOne({
    ownerId: oid,
    branchId: bid,
    medicineId: mid,
  })
    .select("calculatedAt lastNotifiedAlertLevel lastNotifiedAt")
    .lean();

  return {
    branch: { _id: branch._id, name: branch.name },
    medicine: med,
    forecast: {
      ...calc,
      dailySeries: undefined,
      calculatedAt: cachedDoc?.calculatedAt ?? new Date(),
      lastNotifiedAlertLevel: cachedDoc?.lastNotifiedAlertLevel ?? null,
      lastNotifiedAt: cachedDoc?.lastNotifiedAt ?? null,
    },
    config: {
      effective: cfg,
      medicineOverrides: medicineForecasting,
      tenantDefaults: {
        analysisPeriodDays: tenantForecasting.analysisPeriodDays ?? 90,
        approachingLowDays: tenantForecasting.approachingLowDays ?? 30,
        warningDays: tenantForecasting.warningDays ?? 14,
        criticalDays: tenantForecasting.criticalDays ?? 6,
        defaultLeadTimeDays: tenantForecasting.defaultLeadTimeDays ?? null,
        defaultSafetyStockDays: tenantForecasting.defaultSafetyStockDays ?? 7,
        defaultReorderCoverageDays:
          tenantForecasting.defaultReorderCoverageDays ?? 30,
      },
    },
    weeklyTrend,
    dailyTrend: calc.dailySeries.slice(-30).map((d) => ({
      date: d.dayKey,
      rawQty: d.netQty,
      adjustedQty: d.adjustedQty,
      capped: d.capped,
    })),
    batches: batches.map((b) => ({
      _id: b._id,
      batchNumber: b.batchNumber,
      remainingQuantity: b.remainingQuantity,
      expiryDate: b.expiryDate,
      status: b.status,
      isSellable:
        b.status === BatchStatusEnum.ACTIVE &&
        b.remainingQuantity > 0 &&
        new Date(b.expiryDate) > todayStart,
    })),
  };
};

export const updateMedicineForecastSettings = async (
  medicineId,
  input,
  user,
  ip,
) => {
  const oid = toObjectId(user.ownerId);
  const mid = toObjectId(medicineId);

  const med = await MedicineModel.findOne({
    _id: mid,
    $or: [
      { scope: "global", ownerId: null },
      { scope: "tenant", ownerId: oid },
    ],
  })
    .select("_id brandName")
    .lean();
  if (!med) throw NotFoundException({ message: "Medicine not found" });

  const setFields = { updatedBy: user._id };
  for (const key of [
    "analysisPeriodDays",
    "leadTimeDays",
    "safetyStockDays",
    "desiredCoverageDays",
    "alertsEnabled",
  ]) {
    if (input[key] !== undefined) {
      setFields[`forecasting.${key}`] = input[key];
    }
  }

  const updated = await TenantMedicineSettingModel.findOneAndUpdate(
    { ownerId: oid, medicineId: mid },
    { $set: setFields },
    { upsert: true, new: true },
  ).lean();

  await logActivity({
    ownerId: oid,
    userId: user._id,
    action: ActivityActionEnum.SETTINGS_UPDATED,
    entityType: "medicine_forecast_settings",
    entityId: mid,
    newValues: input,
    ip,
  });

  // Immediately recalculate this medicine across all branches of the tenant
  await recalculateForecastsForOwner(oid, { medicineIds: [mid] });

  return {
    medicineId: mid,
    forecasting: updated.forecasting ?? {},
  };
};
