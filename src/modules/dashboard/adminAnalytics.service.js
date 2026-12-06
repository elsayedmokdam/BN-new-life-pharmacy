import {
  FeedbackStatusEnum,
  RoleEnum,
  SupportTicketStatusEnum,
  UpgradeRequestStatusEnum,
} from "../../common/enum/index.js";
import {
  OcrJobModel,
  PharmacyStockModel,
  PlatformFeedbackModel,
  PrescriptionScanModel,
  PurchaseInvoiceModel,
  SalesInvoiceModel,
  SettingModel,
  SubscriptionCashCollectionModel,
  SubscriptionModel,
  SubscriptionUpgradeRequestModel,
  SupportTicketModel,
  UserModel,
} from "../../DB/models/index.js";
import { resolveEffectiveStatus } from "../../middleware/subscription.middleware.js";

/**
 * Pure helper to compute upgrade conversion & support SLA averages cleanly.
 */
export const computeConversionAndSla = ({
  upgradeSummary = {},
  resolvedTickets = [],
}) => {
  const totalRequests = Object.values(upgradeSummary).reduce(
    (s, n) => s + Number(n || 0),
    0,
  );
  const completedCount = Number(
    upgradeSummary[UpgradeRequestStatusEnum.COMPLETED] || 0,
  );
  const activeCount =
    Number(upgradeSummary[UpgradeRequestStatusEnum.PENDING] || 0) +
    Number(upgradeSummary[UpgradeRequestStatusEnum.CONTACTED] || 0) +
    Number(upgradeSummary[UpgradeRequestStatusEnum.NEGOTIATING] || 0);
  const conversionRatePct =
    totalRequests > 0
      ? Number(((completedCount / totalRequests) * 100).toFixed(1))
      : 0;

  let resolutionHoursSum = 0;
  let resolutionCount = 0;
  let firstResponseHoursSum = 0;
  let firstResponseCount = 0;

  for (const t of resolvedTickets) {
    if (t.createdAt && t.resolvedAt) {
      const h =
        (new Date(t.resolvedAt).getTime() - new Date(t.createdAt).getTime()) /
        3_600_000;
      if (h >= 0) {
        resolutionHoursSum += h;
        resolutionCount += 1;
      }
    }
    if (t.createdAt && t.firstRespondedAt) {
      const h =
        (new Date(t.firstRespondedAt).getTime() -
          new Date(t.createdAt).getTime()) /
        3_600_000;
      if (h >= 0) {
        firstResponseHoursSum += h;
        firstResponseCount += 1;
      }
    }
  }

  return {
    upgradeFunnel: {
      byStatus: upgradeSummary,
      totalRequests,
      activeCount,
      completedCount,
      conversionRatePct,
    },
    avgResolutionHours:
      resolutionCount > 0
        ? Number((resolutionHoursSum / resolutionCount).toFixed(1))
        : null,
    avgFirstResponseHours:
      firstResponseCount > 0
        ? Number((firstResponseHoursSum / firstResponseCount).toFixed(1))
        : null,
  };
};

/**
 * Super Admin Platform Analytics:
 * Strictly aggregated platform-level subscription, adoption, upgrade, support, and feedback metrics.
 * ZERO individual pharmacy revenue, profit, customer, or prescription/patient data is queried or returned.
 */
export const getAdminPlatformAnalytics = async () => {
  const sixMonthsAgo = new Date();
  sixMonthsAgo.setUTCDate(1);
  sixMonthsAgo.setUTCHours(0, 0, 0, 0);
  sixMonthsAgo.setUTCMonth(sixMonthsAgo.getUTCMonth() - 5);

  const [
    totalOwners,
    latestSubs,
    monthlySubsAgg,
    monthlyCashAgg,
    upgradeAgg,
    posOwnerIds,
    stockOwnerIds,
    purchaseOwnerIds,
    ocrOwnerIds,
    rxAiOwnerIds,
    onboardedCount,
    ticketStatusAgg,
    ticketCategoryAgg,
    ticketSlaSample,
    feedbackStatusAgg,
  ] = await Promise.all([
    UserModel.countDocuments({ role: RoleEnum.OWNER }),
    SubscriptionModel.aggregate([
      { $sort: { createdAt: -1 } },
      { $group: { _id: "$ownerId", sub: { $first: "$$ROOT" } } },
    ]),
    SubscriptionModel.aggregate([
      { $match: { createdAt: { $gte: sixMonthsAgo } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
          subscriptionsCreated: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    SubscriptionCashCollectionModel.aggregate([
      { $match: { collectedAt: { $gte: sixMonthsAgo } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$collectedAt" } },
          cashCollectedMinor: { $sum: "$amountMinor" },
          collectionsCount: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    SubscriptionUpgradeRequestModel.aggregate([
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    SalesInvoiceModel.distinct("ownerId"),
    PharmacyStockModel.distinct("ownerId", { quantityOnHand: { $gt: 0 } }),
    PurchaseInvoiceModel.distinct("ownerId"),
    OcrJobModel.distinct("ownerId"),
    PrescriptionScanModel.distinct("ownerId"),
    SettingModel.countDocuments({
      scope: "tenant",
      "onboarding.completedAt": { $ne: null },
    }),
    SupportTicketModel.aggregate([
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    SupportTicketModel.aggregate([
      { $group: { _id: "$category", count: { $sum: 1 } } },
    ]),
    SupportTicketModel.find({
      $or: [
        { resolvedAt: { $ne: null } },
        { firstRespondedAt: { $ne: null } },
      ],
    })
      .select("createdAt firstRespondedAt resolvedAt")
      .sort({ createdAt: -1 })
      .limit(500)
      .lean(),
    PlatformFeedbackModel.aggregate([
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
  ]);

  // Plan distribution across latest subscriptions
  const planMap = new Map();
  for (const row of latestSubs) {
    const sub = row.sub;
    const code = sub.planSnapshot?.code || "UNKNOWN";
    const name = sub.planSnapshot?.name || code;
    const eff = resolveEffectiveStatus(sub);
    if (!planMap.has(code)) {
      planMap.set(code, {
        code,
        name,
        total: 0,
        active: 0,
        grace_period: 0,
        expired: 0,
        suspended: 0,
      });
    }
    const entry = planMap.get(code);
    entry.total += 1;
    entry[eff] = (entry[eff] ?? 0) + 1;
  }

  // Merge monthly trends
  const monthKeys = new Set([
    ...monthlySubsAgg.map((m) => m._id),
    ...monthlyCashAgg.map((m) => m._id),
  ]);
  const subsByMonth = new Map(
    monthlySubsAgg.map((m) => [m._id, m.subscriptionsCreated]),
  );
  const cashByMonth = new Map(monthlyCashAgg.map((m) => [m._id, m]));
  const monthlyTrends = [...monthKeys].sort().map((month) => ({
    month,
    subscriptionsCreated: subsByMonth.get(month) ?? 0,
    cashCollectedMinor: cashByMonth.get(month)?.cashCollectedMinor ?? 0,
    collectionsCount: cashByMonth.get(month)?.collectionsCount ?? 0,
  }));

  const upgradeSummary = Object.fromEntries(
    Object.values(UpgradeRequestStatusEnum).map((s) => [s, 0]),
  );
  for (const r of upgradeAgg) upgradeSummary[r._id] = r.count;

  const ticketByStatus = Object.fromEntries(
    Object.values(SupportTicketStatusEnum).map((s) => [s, 0]),
  );
  for (const r of ticketStatusAgg) ticketByStatus[r._id] = r.count;

  const feedbackByStatus = Object.fromEntries(
    Object.values(FeedbackStatusEnum).map((s) => [s, 0]),
  );
  for (const r of feedbackStatusAgg) feedbackByStatus[r._id] = r.count;

  const { upgradeFunnel, avgResolutionHours, avgFirstResponseHours } =
    computeConversionAndSla({
      upgradeSummary,
      resolvedTickets: ticketSlaSample,
    });

  const pct = (count) =>
    totalOwners > 0 ? Number(((count / totalOwners) * 100).toFixed(1)) : 0;

  return {
    planDistribution: [...planMap.values()].sort((a, b) => b.total - a.total),
    monthlyTrends,
    upgradeFunnel,
    productAdoption: {
      totalTenants: totalOwners,
      posActiveTenants: posOwnerIds.length,
      posAdoptionPct: pct(posOwnerIds.length),
      inventoryActiveTenants: stockOwnerIds.length,
      inventoryAdoptionPct: pct(stockOwnerIds.length),
      purchasesActiveTenants: purchaseOwnerIds.length,
      purchasesAdoptionPct: pct(purchaseOwnerIds.length),
      ocrActiveTenants: ocrOwnerIds.length,
      ocrAdoptionPct: pct(ocrOwnerIds.length),
      aiPrescriptionTenants: rxAiOwnerIds.length,
      aiPrescriptionAdoptionPct: pct(rxAiOwnerIds.length),
      onboardingCompletedTenants: onboardedCount,
      onboardingCompletionPct: pct(onboardedCount),
    },
    supportAnalytics: {
      byStatus: ticketByStatus,
      openCount:
        (ticketByStatus.open || 0) +
        (ticketByStatus.in_progress || 0) +
        (ticketByStatus.waiting_for_owner || 0),
      resolvedCount:
        (ticketByStatus.resolved || 0) + (ticketByStatus.closed || 0),
      byCategory: ticketCategoryAgg.map((c) => ({
        category: c._id,
        count: c.count,
      })),
      avgFirstResponseHours,
      avgResolutionHours,
    },
    feedbackAnalytics: {
      byStatus: feedbackByStatus,
      total: Object.values(feedbackByStatus).reduce((s, n) => s + n, 0),
    },
    generatedAt: new Date().toISOString(),
  };
};
