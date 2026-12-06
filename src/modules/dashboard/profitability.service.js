// Owner-Only Medicine Profitability Analytics Service.
// Strictly reuses existing SalesInvoice / SalesInvoiceItem / SalesReturnItem costing
// (Weighted Average Cost + exact proportional invoice discount & sellable vs damaged return rules).
import {
  ForecastAlertLevelEnum,
  MedicineRankEnum,
  ReturnConditionEnum,
  SaleStatusEnum,
} from "../../common/enum/index.js";
import {
  dayKeyExpr,
  resolvePeriod,
  toObjectId,
} from "../../common/utils/index.js";
import {
  MedicineModel,
  PharmacyModel,
  PharmacyStockModel,
  SalesInvoiceItemModel,
  SalesReturnItemModel,
  StockBatchModel,
  StockForecastModel,
} from "../../DB/models/index.js";
import { classifyDiscountRank } from "../accounting/medicineRank.calc.js";
import { isInventoryForecastingEnabledForOwner } from "../inventory/forecasting.service.js";
import { getTenantSettings } from "../settings/settings.service.js";

const RANK_ORDER = [
  MedicineRankEnum.DIAMOND,
  MedicineRankEnum.GOLD,
  MedicineRankEnum.SILVER,
  MedicineRankEnum.BRONZE,
];

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const median = (nums) => {
  if (!nums.length) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
};

const dateRangeFilter = (field, fromDate, toDate) => {
  if (!fromDate && !toDate) return {};
  const f = {};
  if (fromDate) f.$gte = fromDate;
  if (toDate) f.$lte = toDate;
  return { [field]: f };
};

/**
 * Pure, unit-testable assembler that reconciles per-medicine net revenue,
 * net COGS, gross profit, margin %, trends, rank distribution, and insights.
 */
export const assembleMedicineProfitability = ({
  salesRows = [],
  returnRows = [],
  prevSalesRows = [],
  prevReturnRows = [],
  branchSalesRows = [],
  branchReturnRows = [],
  dailySalesRows = [],
  dailyReturnRows = [],
  stockRows = [],
  fallbackBatchRanks = [],
  forecastRows = [],
  medicinesById = new Map(),
  branchesById = new Map(),
  filters = {},
}) => {
  const minMarginUnits = Math.max(1, Number(filters.minMarginUnits) || 5);
  const topLimit = Math.min(50, Math.max(1, Number(filters.topLimit) || 10));
  const sortBy = filters.sortBy || "grossProfit";
  const rankFilter = filters.rank || null;
  const searchLower = String(filters.search || "").trim().toLowerCase();

  // 1. Index stock & weighted active discount rank per medicine
  const stockByMed = new Map();
  const rankCounts = {
    [MedicineRankEnum.DIAMOND]: 0,
    [MedicineRankEnum.GOLD]: 0,
    [MedicineRankEnum.SILVER]: 0,
    [MedicineRankEnum.BRONZE]: 0,
  };
  let unrankedSkus = 0;

  for (const st of stockRows) {
    const mKey = String(st.medicineId);
    const entry = stockByMed.get(mKey) ?? {
      availableQuantity: 0,
      weightedNum: 0,
      rankedQty: 0,
    };
    const qty = Math.max(0, Number(st.availableQuantity) || 0);
    entry.availableQuantity += qty;
    if (
      qty > 0 &&
      st.activeWeightedDiscountPctBps !== null &&
      st.activeWeightedDiscountPctBps !== undefined
    ) {
      entry.weightedNum += qty * st.activeWeightedDiscountPctBps;
      entry.rankedQty += qty;
    }
    stockByMed.set(mKey, entry);
  }

  const fallbackRankByMed = new Map(
    fallbackBatchRanks.map((r) => [
      String(r._id),
      {
        discountPctBps: r.discountPctBps,
        rank: r.rank ?? classifyDiscountRank(r.discountPctBps),
      },
    ]),
  );

  // Rank distribution across all active medicines with stock (or latest purchased rank)
  const resolvedRankByMed = new Map();
  const allStockMedKeys = new Set([
    ...stockByMed.keys(),
    ...fallbackRankByMed.keys(),
  ]);
  for (const mKey of allStockMedKeys) {
    const st = stockByMed.get(mKey);
    let bps = null;
    let rank = null;
    if (st && st.rankedQty > 0) {
      bps = Math.round(st.weightedNum / st.rankedQty);
      rank = classifyDiscountRank(bps);
    } else if (fallbackRankByMed.has(mKey)) {
      bps = fallbackRankByMed.get(mKey).discountPctBps;
      rank = fallbackRankByMed.get(mKey).rank;
    }
    resolvedRankByMed.set(mKey, { discountPctBps: bps, rank });
    if (st && st.availableQuantity > 0) {
      if (rank && rankCounts[rank] !== undefined) {
        rankCounts[rank] += 1;
      } else {
        unrankedSkus += 1;
      }
    }
  }

  const totalRankedSkus = Object.values(rankCounts).reduce((a, b) => a + b, 0);
  const rankDistribution = {
    totalRankedSkus,
    unrankedSkus,
    tiers: RANK_ORDER.map((r) => ({
      rank: r,
      count: rankCounts[r],
      percentage:
        totalRankedSkus > 0 ? round2((rankCounts[r] / totalRankedSkus) * 100) : 0,
    })),
  };

  // 2. Index returns & previous-period gross profit per medicine
  const retByMed = new Map(returnRows.map((r) => [String(r._id), r]));
  const prevRetByMed = new Map(prevReturnRows.map((r) => [String(r._id), r]));
  const prevProfitByMed = new Map();
  for (const ps of prevSalesRows) {
    const mKey = String(ps._id);
    const pr = prevRetByMed.get(mKey);
    const prevNetRev = (ps.netItemSalesMinor ?? 0) - (pr?.refundMinor ?? 0);
    const prevNetCogs = (ps.cogsMinor ?? 0) - (pr?.restockedCogsMinor ?? 0);
    prevProfitByMed.set(mKey, {
      grossProfitMinor: prevNetRev - prevNetCogs,
      netUnitsSold: Math.max(0, (ps.grossUnits ?? 0) - (pr?.returnedUnits ?? 0)),
    });
  }

  // 3. Branch breakdown per medicine
  const branchRetMap = new Map(
    branchReturnRows.map((r) => [
      `${String(r._id.medicineId)}:${String(r._id.branchId)}`,
      r,
    ]),
  );
  const branchesByMed = new Map();
  for (const bs of branchSalesRows) {
    const mKey = String(bs._id.medicineId);
    const bKey = String(bs._id.branchId);
    const br = branchRetMap.get(`${mKey}:${bKey}`);
    const netUnits = Math.max(0, (bs.grossUnits ?? 0) - (br?.returnedUnits ?? 0));
    const netRev = (bs.netItemSalesMinor ?? 0) - (br?.refundMinor ?? 0);
    const netCogs = (bs.cogsMinor ?? 0) - (br?.restockedCogsMinor ?? 0);
    const grossProfit = netRev - netCogs;
    const list = branchesByMed.get(mKey) ?? [];
    list.push({
      branchId: bKey,
      branchName: branchesById.get(bKey)?.name ?? "—",
      netUnitsSold: netUnits,
      netRevenueMinor: netRev,
      grossProfitMinor: grossProfit,
      profitMarginPct: netRev > 0 ? round2((grossProfit / netRev) * 100) : 0,
    });
    branchesByMed.set(mKey, list);
  }

  // 4. Forecast alert map (worst alert level per medicine across filtered branches)
  const alertSeverityRank = {
    [ForecastAlertLevelEnum.OUT_OF_STOCK]: 4,
    [ForecastAlertLevelEnum.CRITICAL]: 3,
    [ForecastAlertLevelEnum.WARNING]: 2,
    [ForecastAlertLevelEnum.APPROACHING_LOW]: 1,
    [ForecastAlertLevelEnum.NORMAL]: 0,
  };
  const worstAlertByMed = new Map();
  for (const fc of forecastRows) {
    const mKey = String(fc.medicineId);
    const cur = worstAlertByMed.get(mKey);
    if (
      !cur ||
      (alertSeverityRank[fc.alertLevel] ?? 0) >
        (alertSeverityRank[cur.alertLevel] ?? 0)
    ) {
      worstAlertByMed.set(mKey, fc);
    }
  }

  // 5. Assemble per-medicine profitability metrics
  const allMedMetrics = [];
  const salesMedKeys = new Set([
    ...salesRows.map((r) => String(r._id)),
    ...returnRows.map((r) => String(r._id)),
  ]);
  const salesMap = new Map(salesRows.map((r) => [String(r._id), r]));

  for (const mKey of salesMedKeys) {
    const s = salesMap.get(mKey);
    const r = retByMed.get(mKey);
    const med = medicinesById.get(mKey);
    const st = stockByMed.get(mKey);
    const rk = resolvedRankByMed.get(mKey) ?? { discountPctBps: null, rank: null };
    const prev = prevProfitByMed.get(mKey) ?? null;

    const netUnitsSold = Math.max(
      0,
      (s?.grossUnits ?? 0) - (r?.returnedUnits ?? 0),
    );
    const netRevenueMinor = (s?.netItemSalesMinor ?? 0) - (r?.refundMinor ?? 0);
    const netCogsMinor = (s?.cogsMinor ?? 0) - (r?.restockedCogsMinor ?? 0);
    const grossProfitMinor = netRevenueMinor - netCogsMinor;
    const profitMarginPct =
      netRevenueMinor > 0 ? round2((grossProfitMinor / netRevenueMinor) * 100) : 0;
    const avgSellingPriceMinor =
      netUnitsSold > 0 ? Math.round(netRevenueMinor / netUnitsSold) : 0;

    const prevProfit = prev?.grossProfitMinor ?? null;
    let profitChangePct = null;
    if (prevProfit !== null && prevProfit > 0) {
      profitChangePct = round2(
        ((grossProfitMinor - prevProfit) / prevProfit) * 100,
      );
    }
    const prevUnits = prev?.netUnitsSold ?? null;
    let salesTrendPct = null;
    if (prevUnits !== null && prevUnits > 0) {
      salesTrendPct = round2(((netUnitsSold - prevUnits) / prevUnits) * 100);
    }

    const brandName = med?.brandName || s?.name || "—";
    const brandNameAr = med?.brandNameAr || null;

    const row = {
      medicineId: mKey,
      brandName,
      brandNameAr,
      genericName: med?.genericName || null,
      concentration: med?.concentration || null,
      dosageForm: med?.dosageForm || null,
      isStripBased: Boolean(med?.isStripBased),
      stripsPerPack: med?.isStripBased ? Math.max(2, med?.stripsPerPack ?? 2) : 1,
      netUnitsSold,
      netRevenueMinor,
      netCogsMinor,
      grossProfitMinor,
      profitMarginPct,
      avgSellingPriceMinor,
      currentAvailableStock: st?.availableQuantity ?? 0,
      purchaseDiscountPct:
        rk.discountPctBps !== null ? round2(rk.discountPctBps / 100) : null,
      purchaseDiscountPctBps: rk.discountPctBps,
      medicineRank: rk.rank,
      salesTrendPct,
      profitChangePct,
      previousGrossProfitMinor: prevProfit,
      forecastAlertLevel: worstAlertByMed.get(mKey)?.alertLevel ?? null,
      predictedDaysRemaining:
        worstAlertByMed.get(mKey)?.predictedDaysRemaining ?? null,
      branchBreakdown: (branchesByMed.get(mKey) ?? []).sort(
        (a, b) => b.grossProfitMinor - a.grossProfitMinor,
      ),
    };

    // Apply optional rank & search filters
    if (rankFilter && row.medicineRank !== rankFilter) continue;
    if (searchLower) {
      const hay = [
        row.brandName,
        row.brandNameAr,
        row.genericName,
        row.concentration,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!hay.includes(searchLower)) continue;
    }

    allMedMetrics.push(row);
  }

  // 6. Summary totals across filtered medicines
  const totalNetRevenueMinor = allMedMetrics.reduce(
    (sum, r) => sum + r.netRevenueMinor,
    0,
  );
  const totalNetCogsMinor = allMedMetrics.reduce(
    (sum, r) => sum + r.netCogsMinor,
    0,
  );
  const totalGrossProfitMinor = totalNetRevenueMinor - totalNetCogsMinor;
  const totalNetUnitsSold = allMedMetrics.reduce(
    (sum, r) => sum + r.netUnitsSold,
    0,
  );
  const overallGrossMarginPct =
    totalNetRevenueMinor > 0
      ? round2((totalGrossProfitMinor / totalNetRevenueMinor) * 100)
      : 0;

  // 7. Sort topProfitable by requested sortBy
  const sorters = {
    grossProfit: (a, b) => b.grossProfitMinor - a.grossProfitMinor,
    profitMargin: (a, b) =>
      b.profitMarginPct - a.profitMarginPct ||
      b.grossProfitMinor - a.grossProfitMinor,
    unitsSold: (a, b) =>
      b.netUnitsSold - a.netUnitsSold ||
      b.grossProfitMinor - a.grossProfitMinor,
    netRevenue: (a, b) =>
      b.netRevenueMinor - a.netRevenueMinor ||
      b.grossProfitMinor - a.grossProfitMinor,
  };
  const topProfitable = [...allMedMetrics]
    .sort(sorters[sortBy] ?? sorters.grossProfit)
    .slice(0, topLimit);

  // 8. Best Profit Margin leaderboard with minimum volume threshold
  const bestMarginItems = allMedMetrics
    .filter((r) => r.netUnitsSold >= minMarginUnits && r.netRevenueMinor > 0)
    .sort(
      (a, b) =>
        b.profitMarginPct - a.profitMarginPct ||
        b.grossProfitMinor - a.grossProfitMinor,
    )
    .slice(0, topLimit);

  // 9. Daily profit trend (sales minus returns)
  const dailyRetMap = new Map(dailyReturnRows.map((d) => [d._id, d]));
  const dailySalesMap = new Map(dailySalesRows.map((d) => [d._id, d]));
  const allDays = [
    ...new Set([...dailySalesMap.keys(), ...dailyRetMap.keys()]),
  ].sort();
  const profitTrend = allDays.map((date) => {
    const ds = dailySalesMap.get(date);
    const dr = dailyRetMap.get(date);
    const netRevenueMinor =
      (ds?.netItemSalesMinor ?? 0) - (dr?.refundMinor ?? 0);
    const netCogsMinor =
      (ds?.cogsMinor ?? 0) - (dr?.restockedCogsMinor ?? 0);
    return {
      date,
      netRevenueMinor,
      netCogsMinor,
      grossProfitMinor: netRevenueMinor - netCogsMinor,
      unitsSold: Math.max(0, (ds?.grossUnits ?? 0) - (dr?.returnedUnits ?? 0)),
    };
  });

  // 10. Data-backed Business Insights (strictly from real numbers; zero invented advice)
  const soldItems = allMedMetrics.filter((r) => r.netUnitsSold > 0);
  const medProfit = median(soldItems.map((r) => r.grossProfitMinor));
  const medUnits = median(soldItems.map((r) => r.netUnitsSold));
  const sortedUnits = soldItems.map((r) => r.netUnitsSold).sort((a, b) => a - b);
  const q1Units = sortedUnits.length
    ? sortedUnits[Math.floor(sortedUnits.length * 0.25)]
    : 0;
  const q3Units = sortedUnits.length
    ? sortedUnits[Math.floor(sortedUnits.length * 0.75)]
    : 0;
  const sortedProfits = soldItems
    .map((r) => r.grossProfitMinor)
    .sort((a, b) => b - a);
  const top20ProfitCutoff = sortedProfits.length
    ? sortedProfits[Math.min(sortedProfits.length - 1, Math.max(0, Math.ceil(sortedProfits.length * 0.2) - 1))]
    : 0;

  const highProfitHighVolume = soldItems
    .filter(
      (r) =>
        r.grossProfitMinor > 0 &&
        r.grossProfitMinor >= medProfit &&
        r.netUnitsSold >= medUnits,
    )
    .sort((a, b) => b.grossProfitMinor - a.grossProfitMinor)
    .slice(0, 5);

  const highMarginLowVolume = soldItems
    .filter((r) => r.profitMarginPct >= 30 && r.netUnitsSold <= Math.max(q1Units, 3))
    .sort((a, b) => b.profitMarginPct - a.profitMarginPct)
    .slice(0, 5);

  const highVolumeLowMargin = soldItems
    .filter(
      (r) =>
        r.netUnitsSold >= Math.max(q3Units, minMarginUnits) &&
        r.profitMarginPct < 15,
    )
    .sort((a, b) => b.netUnitsSold - a.netUnitsSold)
    .slice(0, 5);

  // Diamond-ranked medicines in active stock that are selling slowly or not at all
  const soldByMedKey = new Map(allMedMetrics.map((r) => [r.medicineId, r]));
  const diamondSlowMovers = [];
  for (const [mKey, st] of stockByMed.entries()) {
    if (st.availableQuantity <= 0) continue;
    const rk = resolvedRankByMed.get(mKey);
    if (rk?.rank !== MedicineRankEnum.DIAMOND) continue;
    const sold = soldByMedKey.get(mKey);
    const units = sold?.netUnitsSold ?? 0;
    if (units <= Math.max(1, q1Units)) {
      const med = medicinesById.get(mKey);
      diamondSlowMovers.push({
        medicineId: mKey,
        brandName: med?.brandName || sold?.brandName || "—",
        brandNameAr: med?.brandNameAr || sold?.brandNameAr || null,
        currentAvailableStock: st.availableQuantity,
        netUnitsSold: units,
        purchaseDiscountPct:
          rk.discountPctBps !== null ? round2(rk.discountPctBps / 100) : null,
        purchaseDiscountPctBps: rk.discountPctBps,
        medicineRank: MedicineRankEnum.DIAMOND,
      });
    }
  }
  diamondSlowMovers.sort((a, b) => a.netUnitsSold - b.netUnitsSold || b.currentAvailableStock - a.currentAvailableStock);

  const profitableLowStock = soldItems
    .filter(
      (r) =>
        r.grossProfitMinor > 0 &&
        r.grossProfitMinor >= top20ProfitCutoff &&
        (r.forecastAlertLevel === ForecastAlertLevelEnum.CRITICAL ||
          r.forecastAlertLevel === ForecastAlertLevelEnum.OUT_OF_STOCK ||
          r.currentAvailableStock <= 0),
    )
    .sort((a, b) => b.grossProfitMinor - a.grossProfitMinor)
    .slice(0, 5);

  const decliningProfitability = allMedMetrics
    .filter(
      (r) =>
        r.previousGrossProfitMinor !== null &&
        r.previousGrossProfitMinor > 0 &&
        r.profitChangePct !== null &&
        r.profitChangePct <= -20,
    )
    .sort((a, b) => (a.profitChangePct ?? 0) - (b.profitChangePct ?? 0))
    .slice(0, 5);

  return {
    summary: {
      totalNetRevenueMinor,
      totalNetCogsMinor,
      totalGrossProfitMinor,
      overallGrossMarginPct,
      totalNetUnitsSold,
      medicinesAnalyzed: allMedMetrics.length,
    },
    topProfitable,
    bestMargin: {
      minVolumeThreshold: minMarginUnits,
      items: bestMarginItems,
    },
    rankDistribution,
    profitTrend,
    insights: {
      highProfitHighVolume,
      highMarginLowVolume,
      highVolumeLowMargin,
      diamondSlowMovers: diamondSlowMovers.slice(0, 5),
      profitableLowStock,
      decliningProfitability,
    },
  };
};

/**
 * Shared aggregation pipeline for net medicine item sales accounting for
 * proportional invoice-level discount allocation and excluding cancelled /
 * pending_delivery / failed-delivery invoices.
 */
const buildSalesItemBaseStages = ({ oid, branchMatch, fromDate, toDate }) => [
  {
    $match: {
      ownerId: oid,
      ...branchMatch,
      ...dateRangeFilter("soldAt", fromDate, toDate),
    },
  },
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
      "inv.status": {
        $nin: [SaleStatusEnum.CANCELLED, SaleStatusEnum.PENDING_DELIVERY],
      },
      "inv.deliveryStatus": { $nin: ["cancelled", "failed"] },
    },
  },
  {
    $addFields: {
      // Invoice-level discount share allocated proportionally to each item's lineTotalMinor
      _invItemsBase: {
        $max: [
          1,
          {
            $subtract: [
              { $ifNull: ["$inv.subtotalMinor", 0] },
              {
                $subtract: [
                  { $ifNull: ["$inv.discountMinor", 0] },
                  { $ifNull: ["$inv.invoiceDiscountAmountMinor", 0] },
                ],
              },
            ],
          },
        ],
      },
    },
  },
  {
    $addFields: {
      _allocatedInvoiceDiscountMinor: {
        $cond: [
          { $gt: [{ $ifNull: ["$inv.invoiceDiscountAmountMinor", 0] }, 0] },
          {
            $round: [
              {
                $divide: [
                  {
                    $multiply: [
                      "$lineTotalMinor",
                      "$inv.invoiceDiscountAmountMinor",
                    ],
                  },
                  "$_invItemsBase",
                ],
              },
              0,
            ],
          },
          0,
        ],
      },
    },
  },
  {
    $addFields: {
      netItemSalesMinor: {
        $max: [
          0,
          { $subtract: ["$lineTotalMinor", "$_allocatedInvoiceDiscountMinor"] },
        ],
      },
    },
  },
];

export const getMedicineProfitabilityAnalytics = async (query, user) => {
  const settings = await getTenantSettings(user.ownerId);
  const range = resolvePeriod(query);
  const oid = toObjectId(user.ownerId);
  const branchMatch = query.branchId
    ? { branchId: toObjectId(query.branchId) }
    : {};

  // Compute equal-length previous comparison period (when finite date range)
  let prevFromDate = null;
  let prevToDate = null;
  if (range.fromDate && range.toDate) {
    const spanMs = Math.max(
      86_400_000,
      range.toDate.getTime() - range.fromDate.getTime() + 1,
    );
    prevToDate = new Date(range.fromDate.getTime() - 1);
    prevFromDate = new Date(range.fromDate.getTime() - spanMs);
  }

  const baseSalesStages = buildSalesItemBaseStages({
    oid,
    branchMatch,
    fromDate: range.fromDate,
    toDate: range.toDate,
  });

  const [
    salesFacet,
    returnFacet,
    prevSalesRows,
    prevReturnRows,
    stockRows,
    fallbackBatchRanks,
    forecastRows,
    branches,
  ] = await Promise.all([
    SalesInvoiceItemModel.aggregate([
      ...baseSalesStages,
      {
        $facet: {
          byMedicine: [
            {
              $group: {
                _id: "$medicineId",
                name: { $first: "$medicineNameSnapshot" },
                grossUnits: { $sum: "$quantity" },
                netItemSalesMinor: { $sum: "$netItemSalesMinor" },
                cogsMinor: { $sum: "$lineCogsMinor" },
              },
            },
          ],
          byMedicineBranch: [
            {
              $group: {
                _id: { medicineId: "$medicineId", branchId: "$branchId" },
                grossUnits: { $sum: "$quantity" },
                netItemSalesMinor: { $sum: "$netItemSalesMinor" },
                cogsMinor: { $sum: "$lineCogsMinor" },
              },
            },
          ],
          byDay: [
            {
              $group: {
                _id: dayKeyExpr("$soldAt"),
                grossUnits: { $sum: "$quantity" },
                netItemSalesMinor: { $sum: "$netItemSalesMinor" },
                cogsMinor: { $sum: "$lineCogsMinor" },
              },
            },
          ],
        },
      },
    ]),
    SalesReturnItemModel.aggregate([
      {
        $match: {
          ownerId: oid,
          ...branchMatch,
          ...dateRangeFilter("createdAt", range.fromDate, range.toDate),
        },
      },
      {
        $facet: {
          byMedicine: [
            {
              $group: {
                _id: "$medicineId",
                returnedUnits: { $sum: "$quantity" },
                refundMinor: { $sum: "$refundAmountMinor" },
                restockedCogsMinor: {
                  $sum: {
                    $cond: [
                      { $eq: ["$condition", ReturnConditionEnum.SELLABLE] },
                      { $multiply: ["$quantity", "$unitCostMinor"] },
                      0,
                    ],
                  },
                },
              },
            },
          ],
          byMedicineBranch: [
            {
              $group: {
                _id: { medicineId: "$medicineId", branchId: "$branchId" },
                returnedUnits: { $sum: "$quantity" },
                refundMinor: { $sum: "$refundAmountMinor" },
                restockedCogsMinor: {
                  $sum: {
                    $cond: [
                      { $eq: ["$condition", ReturnConditionEnum.SELLABLE] },
                      { $multiply: ["$quantity", "$unitCostMinor"] },
                      0,
                    ],
                  },
                },
              },
            },
          ],
          byDay: [
            {
              $group: {
                _id: dayKeyExpr("$createdAt"),
                returnedUnits: { $sum: "$quantity" },
                refundMinor: { $sum: "$refundAmountMinor" },
                restockedCogsMinor: {
                  $sum: {
                    $cond: [
                      { $eq: ["$condition", ReturnConditionEnum.SELLABLE] },
                      { $multiply: ["$quantity", "$unitCostMinor"] },
                      0,
                    ],
                  },
                },
              },
            },
          ],
        },
      },
    ]),
    prevFromDate && prevToDate
      ? SalesInvoiceItemModel.aggregate([
          ...buildSalesItemBaseStages({
            oid,
            branchMatch,
            fromDate: prevFromDate,
            toDate: prevToDate,
          }),
          {
            $group: {
              _id: "$medicineId",
              grossUnits: { $sum: "$quantity" },
              netItemSalesMinor: { $sum: "$netItemSalesMinor" },
              cogsMinor: { $sum: "$lineCogsMinor" },
            },
          },
        ])
      : [],
    prevFromDate && prevToDate
      ? SalesReturnItemModel.aggregate([
          {
            $match: {
              ownerId: oid,
              ...branchMatch,
              ...dateRangeFilter("createdAt", prevFromDate, prevToDate),
            },
          },
          {
            $group: {
              _id: "$medicineId",
              returnedUnits: { $sum: "$quantity" },
              refundMinor: { $sum: "$refundAmountMinor" },
              restockedCogsMinor: {
                $sum: {
                  $cond: [
                    { $eq: ["$condition", ReturnConditionEnum.SELLABLE] },
                    { $multiply: ["$quantity", "$unitCostMinor"] },
                    0,
                  ],
                },
              },
            },
          },
        ])
      : [],
    PharmacyStockModel.find({ ownerId: oid, ...branchMatch })
      .select(
        "medicineId branchId availableQuantity activeWeightedDiscountPctBps activeDiscountRank",
      )
      .lean(),
    StockBatchModel.aggregate([
      {
        $match: {
          ownerId: oid,
          ...branchMatch,
          purchaseDiscountPctBps: { $ne: null },
        },
      },
      { $sort: { createdAt: -1 } },
      {
        $group: {
          _id: "$medicineId",
          discountPctBps: { $first: "$purchaseDiscountPctBps" },
          rank: { $first: "$purchaseDiscountRank" },
        },
      },
    ]),
    (await isInventoryForecastingEnabledForOwner(oid))
      ? StockForecastModel.find({
          ownerId: oid,
          ...branchMatch,
          alertLevel: {
            $in: [
              ForecastAlertLevelEnum.CRITICAL,
              ForecastAlertLevelEnum.OUT_OF_STOCK,
            ],
          },
        })
          .select("medicineId branchId alertLevel predictedDaysRemaining")
          .lean()
      : Promise.resolve([]),
    PharmacyModel.find({ ownerId: oid }).select("_id name").lean(),
  ]);

  const sf = salesFacet[0] ?? {
    byMedicine: [],
    byMedicineBranch: [],
    byDay: [],
  };
  const rf = returnFacet[0] ?? {
    byMedicine: [],
    byMedicineBranch: [],
    byDay: [],
  };

  // Batch-load referenced Medicine metadata in one query
  const neededMedIds = [
    ...new Set([
      ...sf.byMedicine.map((r) => String(r._id)),
      ...rf.byMedicine.map((r) => String(r._id)),
      ...stockRows.map((r) => String(r.medicineId)),
    ]),
  ];

  const meds = neededMedIds.length
    ? await MedicineModel.find({ _id: { $in: neededMedIds } })
        .select(
          "_id brandName brandNameAr genericName concentration dosageForm isStripBased stripsPerPack",
        )
        .lean()
    : [];

  const medicinesById = new Map(meds.map((m) => [String(m._id), m]));
  const branchesById = new Map(branches.map((b) => [String(b._id), b]));

  const assembled = assembleMedicineProfitability({
    salesRows: sf.byMedicine,
    returnRows: rf.byMedicine,
    prevSalesRows,
    prevReturnRows,
    branchSalesRows: sf.byMedicineBranch,
    branchReturnRows: rf.byMedicineBranch,
    dailySalesRows: sf.byDay,
    dailyReturnRows: rf.byDay,
    stockRows,
    fallbackBatchRanks,
    forecastRows,
    medicinesById,
    branchesById,
    filters: query,
  });

  return {
    period: {
      period: range.period,
      from: range.from,
      to: range.to,
      previousFrom: prevFromDate
        ? prevFromDate.toISOString().slice(0, 10)
        : null,
      previousTo: prevToDate ? prevToDate.toISOString().slice(0, 10) : null,
      currency: settings.currency,
      timezone: settings.timezone,
    },
    ...assembled,
  };
};
