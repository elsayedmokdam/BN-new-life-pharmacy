import mongoose from "mongoose";
import { ForbiddenException } from "../../common/exceptions/index.js";
import {
  BranchStatusEnum,
  DiscrepancyStatusEnum,
  RoleEnum,
  ShiftStatusEnum,
  SubscriptionStatusEnum,
  UserStatusEnum,
  BRANCH_SCOPED_ROLES,
  isBranchScopedRole,
} from "../../common/enum/index.js";
import {
  dayKeyExpr,
  resolvePeriod,
  toObjectId,
} from "../../common/utils/index.js";
import {
  ExpenseModel,
  PharmacyModel,
  PharmacyStockModel,
  PurchaseInvoiceModel,
  SalesInvoiceItemModel,
  SalesInvoiceModel,
  ShiftHandoverModel,
  ShiftModel,
  SubscriptionCashCollectionModel,
  SubscriptionModel,
  UserModel,
} from "../../DB/models/index.js";
import { resolveEffectiveStatus } from "../../middleware/subscription.middleware.js";
import {
  computeFinancialSummary,
  computeInventoryValuation,
} from "../accounting/profit.service.js";
import {
  getDeadStockReport,
  getExpiryAlerts,
  getLowStockAlerts,
} from "../inventory/inventory.service.js";
import {
  getForecastSummary,
  isInventoryForecastingEnabledForOwner,
  listForecasts,
} from "../inventory/forecasting.service.js";
import { getTenantSettings } from "../settings/settings.service.js";
import { serializeActiveShift } from "../shift/shift.serializer.js";

/**
 * Super Admin Platform Dashboard (Section 11.1):
 * Strictly platform-level KPIs; ZERO individual pharmacy sales/profit exposure.
 */
export const adminDashboard = async () => {
  const [ownersByStatus, totalBranches, latestSubs, cashTotals] =
    await Promise.all([
      UserModel.aggregate([
        { $match: { role: RoleEnum.OWNER } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      PharmacyModel.countDocuments({}),
      SubscriptionModel.aggregate([
        { $sort: { createdAt: -1 } },
        { $group: { _id: "$ownerId", sub: { $first: "$$ROOT" } } },
      ]),
      SubscriptionCashCollectionModel.aggregate([
        {
          $group: {
            _id: null,
            totalCashCollectedMinor: { $sum: "$amountMinor" },
            collectionsCount: { $sum: 1 },
          },
        },
      ]),
    ]);

  const oMap = Object.fromEntries(ownersByStatus.map((r) => [r._id, r.count]));
  const subCounts = {
    active: 0,
    grace_period: 0,
    expired: 0,
    suspended: 0,
  };
  const expiringSoon = [];
  const in14Days = new Date(Date.now() + 14 * 86_400_000);

  for (const row of latestSubs) {
    const eff = resolveEffectiveStatus(row.sub);
    subCounts[eff] = (subCounts[eff] ?? 0) + 1;
    if (
      (eff === SubscriptionStatusEnum.ACTIVE ||
        eff === SubscriptionStatusEnum.GRACE_PERIOD) &&
      new Date(row.sub.expiresAt) <= in14Days
    ) {
      expiringSoon.push({
        subscriptionId: row.sub._id,
        ownerId: row.sub.ownerId,
        planName: row.sub.planSnapshot?.name,
        expiresAt: row.sub.expiresAt,
        effectiveStatus: eff,
      });
    }
  }

  return {
    owners: {
      total: (oMap[UserStatusEnum.ACTIVE] ?? 0) + (oMap[UserStatusEnum.INACTIVE] ?? 0),
      active: oMap[UserStatusEnum.ACTIVE] ?? 0,
      inactive: oMap[UserStatusEnum.INACTIVE] ?? 0,
    },
    totalBranches,
    subscriptions: subCounts,
    cashSubscriptionsCollectedMinor: cashTotals[0]?.totalCashCollectedMinor ?? 0,
    cashCollectionsCount: cashTotals[0]?.collectionsCount ?? 0,
    expiringSoon,
    health: {
      database: mongoose.connection.readyState === 1 ? "connected" : "degraded",
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    },
  };
};

/**
 * Pharmacist Owner Business Analytics Dashboard (Section 11.2).
 */
export const ownerDashboard = async (query, user) => {
  const settings = await getTenantSettings(user.ownerId);
  const range = resolvePeriod(query);
  const oid = toObjectId(user.ownerId);
  const branchMatch = query.branchId ? { branchId: toObjectId(query.branchId) } : {};
  const dateFilter = (field) =>
    range.fromDate && range.toDate
      ? { [field]: { $gte: range.fromDate, $lte: range.toDate } }
      : {};

  const forecastingEnabled = await isInventoryForecastingEnabledForOwner(oid);

  const [
    financial,
    valuation,
    totalBranches,
    activeEmployees,
    salesTrend,
    purchasesTrend,
    expensesTrend,
    topSelling,
    leastSelling,
    lowStock,
    forecastSummary,
    urgentForecasts,
    expiry,
    deadStock,
    recentDiscrepancies,
    branchPerf,
  ] = await Promise.all([
    computeFinancialSummary({
      ownerId: user.ownerId,
      branchId: query.branchId,
      fromDate: range.fromDate,
      toDate: range.toDate,
    }),
    computeInventoryValuation({
      ownerId: user.ownerId,
      branchId: query.branchId,
      slowStockDays: settings.slowStockDays,
      timezone: settings.timezone,
    }),
    PharmacyModel.countDocuments({
      ownerId: oid,
      status: BranchStatusEnum.ACTIVE,
    }),
    UserModel.countDocuments({
      ownerId: oid,
      role: { $in: BRANCH_SCOPED_ROLES },
      status: UserStatusEnum.ACTIVE,
    }),
    SalesInvoiceModel.aggregate([
      { $match: { ownerId: oid, ...branchMatch, ...dateFilter("soldAt") } },
      {
        $group: {
          _id: dayKeyExpr("$soldAt"),
          salesMinor: { $sum: "$totalMinor" },
          grossProfitMinor: { $sum: "$grossProfitMinor" },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    PurchaseInvoiceModel.aggregate([
      {
        $match: {
          ownerId: oid,
          ...branchMatch,
          status: "approved",
          ...dateFilter("invoiceDate"),
        },
      },
      {
        $group: {
          _id: dayKeyExpr("$invoiceDate"),
          purchasesMinor: { $sum: "$totalMinor" },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    ExpenseModel.aggregate([
      {
        $match: {
          ownerId: oid,
          ...branchMatch,
          status: "active",
          ...dateFilter("expenseDate"),
        },
      },
      {
        $group: {
          _id: dayKeyExpr("$expenseDate"),
          expensesMinor: { $sum: "$amountMinor" },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    SalesInvoiceItemModel.aggregate([
      { $match: { ownerId: oid, ...branchMatch, ...dateFilter("soldAt") } },
      {
        $group: {
          _id: "$medicineId",
          name: { $first: "$medicineNameSnapshot" },
          quantitySold: { $sum: { $subtract: ["$quantity", "$returnedQuantity"] } },
          revenueMinor: { $sum: "$lineTotalMinor" },
        },
      },
      { $sort: { quantitySold: -1 } },
      { $limit: 8 },
    ]),
    SalesInvoiceItemModel.aggregate([
      { $match: { ownerId: oid, ...branchMatch, ...dateFilter("soldAt") } },
      {
        $group: {
          _id: "$medicineId",
          name: { $first: "$medicineNameSnapshot" },
          quantitySold: { $sum: { $subtract: ["$quantity", "$returnedQuantity"] } },
          revenueMinor: { $sum: "$lineTotalMinor" },
        },
      },
      { $sort: { quantitySold: 1 } },
      { $limit: 8 },
    ]),
    getLowStockAlerts({ branchId: query.branchId }, user),
    forecastingEnabled
      ? getForecastSummary({ branchId: query.branchId }, user)
      : Promise.resolve(null),
    forecastingEnabled
      ? listForecasts(
          {
            branchId: query.branchId,
            alertsOnly: "true",
            limit: "8",
            sortBy: "urgency",
          },
          user,
        )
      : Promise.resolve(null),
    getExpiryAlerts({ branchId: query.branchId, days: 90 }, user),
    getDeadStockReport(
      { branchId: query.branchId, days: settings.slowStockDays, limit: "10" },
      user,
    ),
    ShiftHandoverModel.find({
      ownerId: oid,
      ...branchMatch,
      discrepancyStatus: { $ne: DiscrepancyStatusEnum.BALANCED },
    })
      .sort({ handedOverAt: -1 })
      .limit(10)
      .populate("branchId", "name")
      .populate("employeeId", "fullName")
      .lean(),
    SalesInvoiceModel.aggregate([
      { $match: { ownerId: oid, ...dateFilter("soldAt") } },
      {
        $group: {
          _id: "$branchId",
          cashSalesMinor: { $sum: "$totalMinor" },
          grossProfitMinor: { $sum: "$grossProfitMinor" },
          salesCount: { $sum: 1 },
        },
      },
      {
        $lookup: {
          from: "pharmacies",
          localField: "_id",
          foreignField: "_id",
          as: "branch",
        },
      },
      {
        $project: {
          branchId: "$_id",
          branchName: { $arrayElemAt: ["$branch.name", 0] },
          cashSalesMinor: 1,
          grossProfitMinor: 1,
          salesCount: 1,
        },
      },
      { $sort: { cashSalesMinor: -1 } },
    ]),
  ]);

  // Merge trend series by date
  const dates = new Set([
    ...salesTrend.map((x) => x._id),
    ...purchasesTrend.map((x) => x._id),
    ...expensesTrend.map((x) => x._id),
  ]);
  const sMap = new Map(salesTrend.map((x) => [x._id, x]));
  const pMap = new Map(purchasesTrend.map((x) => [x._id, x]));
  const eMap = new Map(expensesTrend.map((x) => [x._id, x]));
  const trends = [...dates].sort().map((date) => ({
    date,
    cashSalesMinor: sMap.get(date)?.salesMinor ?? 0,
    grossProfitMinor: sMap.get(date)?.grossProfitMinor ?? 0,
    purchasesMinor: pMap.get(date)?.purchasesMinor ?? 0,
    expensesMinor: eMap.get(date)?.expensesMinor ?? 0,
    salesCount: sMap.get(date)?.count ?? 0,
  }));

  return {
    period: {
      period: range.period,
      from: range.from,
      to: range.to,
      currency: settings.currency,
      timezone: settings.timezone,
    },
    kpis: {
      ...financial,
      ...valuation,
      totalBranches,
      activeEmployees,
    },
    charts: {
      trends,
      branchComparison: branchPerf,
    },
    analytics: {
      topSelling,
      leastSelling,
      lowStockCount: forecastingEnabled
        ? (forecastSummary?.counts?.totalAlerts ?? lowStock.length)
        : lowStock.length,
      lowStockItems: lowStock.slice(0, 10),
      predictiveAlerts: forecastingEnabled
        ? {
            counts: forecastSummary?.counts ?? {
              outOfStock: 0,
              critical: 0,
              warning: 0,
              approachingLow: 0,
              normal: 0,
              totalAlerts: 0,
              insufficientData: 0,
              noDemand: 0,
              needsReorder: 0,
            },
            lastCalculatedAt: forecastSummary?.lastCalculatedAt ?? null,
            urgentItems: urgentForecasts?.data ?? [],
          }
        : null,
      expiryCounts: expiry.counts,
      deadStockCount: deadStock.meta.total,
      deadStockFrozenCapitalMinor: deadStock.totalFrozenCapitalMinor,
      recentDiscrepancies,
    },
  };
};

/**
 * Staff Operational Dashboard (Section 11.3):
 * Shows ONLY authorized operational info — ZERO profits, sales totals, or expected cash!
 */
export const staffDashboard = async (query, user) => {
  const assignedBranches = await PharmacyModel.find({
    ownerId: user.ownerId,
    ...(isBranchScopedRole(user.role)
      ? { _id: { $in: user.assignedBranchIds } }
      : {}),
    status: BranchStatusEnum.ACTIVE,
  })
    .select("name address phone")
    .sort({ name: 1 })
    .lean();

  let activeBranchId = assignedBranches[0]?._id ?? null;
  if (query.branchId) {
    const requestedId = String(query.branchId);
    const allowedMatch = assignedBranches.find(
      (b) => String(b._id) === requestedId,
    );
    if (!allowedMatch) {
      throw ForbiddenException({
        message: "You do not have access to this branch",
      });
    }
    activeBranchId = allowedMatch._id;
  }

  let currentShift = null;
  let availableMedicinesCount = 0;

  if (activeBranchId) {
    const [shift, medCount] = await Promise.all([
      ShiftModel.findOne({
        ownerId: user.ownerId,
        branchId: activeBranchId,
        status: ShiftStatusEnum.OPEN,
      })
        .populate("branchId", "name")
        .populate("employeeId", "fullName")
        .lean(),
      PharmacyStockModel.countDocuments({
        ownerId: user.ownerId,
        branchId: activeBranchId,
        availableQuantity: { $gt: 0 },
      }),
    ]);
    currentShift = serializeActiveShift(shift, RoleEnum.STAFF);
    availableMedicinesCount = medCount;
  }

  return {
    assignedBranches,
    selectedBranchId: activeBranchId ?? null,
    currentShift,
    availableMedicinesCount,
    permissions: user.permissions ?? {},
  };
};
