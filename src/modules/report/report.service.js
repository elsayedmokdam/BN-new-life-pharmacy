import { ReportKindEnum as K } from "../../common/enum/index.js";
import { resolvePeriod, toObjectId } from "../../common/utils/index.js";
import {
  ExpenseModel,
  PharmacyModel,
  PharmacyStockModel,
  PurchaseInvoiceModel,
  SalesInvoiceModel,
  SalesReturnModel,
  ShiftAttendanceModel,
  ShiftHandoverModel,
  SupplierLedgerModel,
} from "../../DB/models/index.js";
import {
  computeFinancialSummary,
  computeInventoryValuation,
} from "../accounting/profit.service.js";
import { compareBranches } from "../branch/branch.service.js";
import { resolveTenantBranding } from "../settings/branding.service.js";
import { getTenantSettings } from "../settings/settings.service.js";

export const MAX_JSON_ROWS = 500;
export const MAX_EXPORT_ROWS = 5000;

const dateRangeFilter = (field, range) =>
  range.fromDate && range.toDate
    ? { [field]: { $gte: range.fromDate, $lte: range.toDate } }
    : {};

const fmtDay = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "-");

export const buildReport = async (
  kind,
  q = {},
  user,
  { maxRows = MAX_JSON_ROWS, forExport = false } = {},
) => {
  const [settings, selectedBranch] = await Promise.all([
    getTenantSettings(user.ownerId),
    q.branchId
      ? PharmacyModel.findOne({ _id: q.branchId, ownerId: user.ownerId })
          .select("name address phone receiptHeader receiptFooter")
          .lean()
      : Promise.resolve(null),
  ]);
  const branding = await resolveTenantBranding(user.ownerId, {
    includeLogoBuffer: forExport,
    branch: selectedBranch,
  });
  const range =
    q.from || q.to
      ? resolvePeriod({
          period: "custom",
          from: q.from ?? q.to,
          to: q.to ?? q.from,
        })
      : resolvePeriod({ period: q.period ?? "this_month" });

  const oid = toObjectId(user.ownerId);
  const branchMatch = q.branchId ? { branchId: toObjectId(q.branchId) } : {};

  const meta = {
    kind,
    businessName: branding.displayName,
    ...(forExport
      ? { branding }
      : {
          branding: {
            displayName: branding.displayName,
            commercialName: branding.commercialName,
            logoUrl: branding.logoUrl,
            branch: branding.branch,
          },
        }),
    currency: settings.currency,
    timezone: settings.timezone,
    period: { period: range.period, from: range.from, to: range.to },
    generatedAt: new Date().toISOString(),
  };

  const [financial, valuation] = await Promise.all([
    computeFinancialSummary({
      ownerId: user.ownerId,
      branchId: q.branchId,
      fromDate: range.fromDate,
      toDate: range.toDate,
    }),
    computeInventoryValuation({
      ownerId: user.ownerId,
      branchId: q.branchId,
      slowStockDays: settings.slowStockDays,
      timezone: settings.timezone,
    }),
  ]);

  let rows = [];
  let summary = { ...financial };

  if (kind === K.SALES) {
    const filter = {
      ownerId: oid,
      ...branchMatch,
      ...(q.employeeId ? { cashierId: toObjectId(q.employeeId) } : {}),
      ...dateRangeFilter("soldAt", range),
    };
    const docs = await SalesInvoiceModel.find(filter)
      .sort({ soldAt: -1 })
      .limit(maxRows)
      .populate("branchId", "name")
      .populate("cashierId", "fullName")
      .lean();
    rows = docs.map((d) => ({
      invoiceNumber: d.invoiceNumber,
      date: fmtDay(d.soldAt),
      branch: d.branchId?.name ?? "-",
      employee: d.cashierId?.fullName ?? "-",
      amountMinor: d.totalMinor,
      cogsMinor: d.totalCogsMinor,
      profitMinor: d.grossProfitMinor,
      status: d.status,
    }));
  } else if (kind === K.PURCHASES) {
    const filter = {
      ownerId: oid,
      ...branchMatch,
      status: "approved",
      ...(q.supplierId ? { supplierId: toObjectId(q.supplierId) } : {}),
      ...dateRangeFilter("invoiceDate", range),
    };
    const docs = await PurchaseInvoiceModel.find(filter)
      .sort({ invoiceDate: -1 })
      .limit(maxRows)
      .populate("branchId", "name")
      .populate("supplierId", "name")
      .populate("createdBy", "fullName")
      .lean();
    rows = docs.map((d) => ({
      invoiceNumber: d.invoiceNumber,
      date: fmtDay(d.invoiceDate),
      branch: d.branchId?.name ?? "-",
      supplier: d.supplierId?.name ?? "-",
      employee: d.createdBy?.fullName ?? "-",
      amountMinor: d.totalMinor,
      status: d.status,
    }));
  } else if (kind === K.PROFIT) {
    const cmp = await compareBranches(q, user);
    rows = cmp.branches.map((b) => ({
      branch: b.branchName,
      cashSalesMinor: b.cashSalesMinor,
      cashRefundsMinor: b.cashRefundsMinor,
      netSalesRevenueMinor: b.netSalesRevenueMinor,
      cogsMinor: b.cogsMinor,
      grossProfitMinor: b.grossProfitMinor,
      totalExpensesMinor: b.totalExpensesMinor,
      inventoryLossesMinor: b.inventoryLossesMinor,
      netProfitMinor: b.netProfitMinor,
    }));
  } else if (kind === K.EXPENSES) {
    const filter = {
      ownerId: oid,
      ...branchMatch,
      status: "active",
      ...(q.categoryId ? { categoryId: toObjectId(q.categoryId) } : {}),
      ...dateRangeFilter("expenseDate", range),
    };
    const docs = await ExpenseModel.find(filter)
      .sort({ expenseDate: -1 })
      .limit(maxRows)
      .populate("branchId", "name")
      .populate("categoryId", "name nameAr")
      .populate("createdBy", "fullName")
      .lean();
    rows = docs.map((d) => ({
      date: fmtDay(d.expenseDate),
      branch: d.branchId?.name ?? "-",
      category: d.categoryId?.name ?? "-",
      categoryAr: d.categoryId?.nameAr ?? d.categoryId?.name ?? "-",
      expenseGroup: d.expenseGroup ?? "operating",
      employee: d.createdBy?.fullName ?? "-",
      amountMinor: d.amountMinor,
      paidFromDrawer: d.paidFromDrawer,
      otherDescription: d.otherDescription || "",
      notes: d.otherDescription
        ? d.description && d.description !== d.otherDescription
          ? `${d.otherDescription} — ${d.description}`
          : d.otherDescription
        : d.description,
    }));
  } else if (kind === K.INVENTORY_VALUATION) {
    summary = { ...valuation };
    const docs = await PharmacyStockModel.find({
      ownerId: oid,
      ...branchMatch,
      availableQuantity: { $gt: 0 },
    })
      .sort({ availableQuantity: -1 })
      .limit(maxRows)
      .populate("branchId", "name")
      .populate("medicineId", "brandName barcode")
      .lean();
    rows = docs.map((d) => ({
      branch: d.branchId?.name ?? "-",
      medicine: d.medicineId?.brandName ?? "-",
      quantity: d.availableQuantity,
      unitCostMinor: d.weightedAvgCostMinor,
      amountMinor: d.availableQuantity * d.weightedAvgCostMinor,
      sellingPriceMinor: d.sellingPriceMinor,
      status: d.stockStatus,
    }));
  } else if (kind === K.HANDOVERS) {
    const filter = {
      ownerId: oid,
      ...branchMatch,
      ...(q.employeeId ? { employeeId: toObjectId(q.employeeId) } : {}),
      ...dateRangeFilter("handedOverAt", range),
    };
    const docs = await ShiftHandoverModel.find(filter)
      .sort({ handedOverAt: -1 })
      .limit(maxRows)
      .populate("branchId", "name")
      .populate("employeeId", "fullName")
      .lean();
    rows = docs.map((d) => ({
      date: fmtDay(d.handedOverAt),
      branch: d.branchId?.name ?? "-",
      employee: d.employeeId?.fullName ?? "-",
      expectedMinor: d.expectedCashMinor,
      actualMinor: d.actualCashMinor,
      differenceMinor: d.differenceMinor,
      status: d.discrepancyStatus,
      notes: d.notes ?? "",
    }));
  } else if (kind === K.RETURNS) {
    const filter = {
      ownerId: oid,
      ...branchMatch,
      ...dateRangeFilter("returnedAt", range),
    };
    const docs = await SalesReturnModel.find(filter)
      .sort({ returnedAt: -1 })
      .limit(maxRows)
      .populate("branchId", "name")
      .populate("salesInvoiceId", "invoiceNumber")
      .populate("processedBy", "fullName")
      .lean();
    rows = docs.map((d) => ({
      invoiceNumber: d.returnNumber,
      origInvoice: d.salesInvoiceId?.invoiceNumber ?? "-",
      date: fmtDay(d.returnedAt),
      branch: d.branchId?.name ?? "-",
      employee: d.processedBy?.fullName ?? "-",
      amountMinor: d.totalRefundMinor,
      notes: d.reason,
    }));
  } else if (kind === K.BRANCH_COMPARISON) {
    const cmp = await compareBranches(q, user);
    rows = cmp.branches;
  } else if (kind === K.STAFF_PERFORMANCE) {
    const docs = await SalesInvoiceModel.aggregate([
      { $match: { ownerId: oid, ...branchMatch, ...dateRangeFilter("soldAt", range) } },
      {
        $group: {
          _id: "$cashierId",
          salesCount: { $sum: 1 },
          amountMinor: { $sum: "$totalMinor" },
          profitMinor: { $sum: "$grossProfitMinor" },
        },
      },
      {
        $lookup: {
          from: "users",
          localField: "_id",
          foreignField: "_id",
          as: "u",
        },
      },
      {
        $project: {
          employeeId: "$_id",
          employee: { $arrayElemAt: ["$u.fullName", 0] },
          salesCount: 1,
          amountMinor: 1,
          profitMinor: 1,
        },
      },
      { $sort: { amountMinor: -1 } },
    ]);
    rows = docs;
  } else if (kind === K.DELIVERY_PERFORMANCE) {
    const docs = await SalesInvoiceModel.find({
      ownerId: oid,
      ...branchMatch,
      invoiceType: "delivery",
      ...dateRangeFilter("soldAt", range),
    })
      .sort({ soldAt: -1 })
      .limit(maxRows)
      .populate("branchId", "name")
      .lean();
    rows = docs.map((d) => ({
      invoiceNumber: d.invoiceNumber,
      date: fmtDay(d.soldAt),
      branch: d.branchId?.name ?? "-",
      assignee: d.deliveryAssigneeSnapshot?.fullName ?? "-",
      assigneeType: d.deliveryAssigneeSnapshot?.type ?? "-",
      amountMinor: d.totalMinor,
      paidMinor: d.paidMinor ?? 0,
      unpaidMinor: d.unpaidMinor ?? 0,
      riderShortageMinor: d.deliveryRiderShortageMinor ?? 0,
      status: d.deliveryStatus ?? d.status,
    }));
  } else if (kind === K.SUPPLIER_LEDGER) {
    const docs = await SupplierLedgerModel.aggregate([
      {
        $match: {
          ownerId: oid,
          ...branchMatch,
          ...(q.supplierId ? { supplierId: toObjectId(q.supplierId) } : {}),
          ...dateRangeFilter("occurredAt", range),
        },
      },
      {
        $group: {
          _id: "$supplierId",
          purchasesMinor: {
            $sum: { $cond: [{ $gt: ["$deltaMinor", 0] }, "$deltaMinor", 0] },
          },
          creditsAndPaymentsMinor: {
            $sum: {
              $cond: [{ $lt: ["$deltaMinor", 0] }, { $abs: "$deltaMinor" }, 0],
            },
          },
          netBalanceMinor: { $sum: "$deltaMinor" },
          entriesCount: { $sum: 1 },
        },
      },
      {
        $lookup: {
          from: "suppliers",
          localField: "_id",
          foreignField: "_id",
          as: "s",
        },
      },
      {
        $project: {
          supplierId: "$_id",
          supplier: { $arrayElemAt: ["$s.name", 0] },
          purchasesMinor: 1,
          creditsAndPaymentsMinor: 1,
          netBalanceMinor: 1,
          entriesCount: 1,
        },
      },
      { $sort: { netBalanceMinor: -1 } },
    ]);
    rows = docs;
  } else if (kind === K.ATTENDANCE) {
    const filter = {
      ownerId: oid,
      ...branchMatch,
      ...(q.employeeId ? { employeeId: toObjectId(q.employeeId) } : {}),
    };
    if (range.from || range.to) {
      filter.businessDate = {};
      if (range.from) filter.businessDate.$gte = range.from;
      if (range.to) filter.businessDate.$lte = range.to;
    }
    const docs = await ShiftAttendanceModel.find(filter)
      .sort({ businessDate: -1, scheduledStartAt: -1 })
      .limit(maxRows)
      .populate("branchId", "name")
      .populate("employeeId", "fullName")
      .lean();
    rows = docs.map((d) => ({
      date: d.businessDate,
      branch: d.branchId?.name ?? "-",
      employee: d.employeeId?.fullName ?? "-",
      schedule: d.scheduleNameSnapshot ?? "-",
      delayMinutes: d.delayMinutes ?? 0,
      status: d.status,
      notes: d.excusedReason ?? "",
    }));
  }

  return {
    ...meta,
    summary,
    rows,
    totalRows: rows.length,
  };
};
