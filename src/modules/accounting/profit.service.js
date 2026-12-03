// Single source of truth for Owner financial KPIs, P&L, and inventory valuation.
import {
  BatchStatusEnum,
  StockAdjustmentTypeEnum,
} from "../../common/enum/index.js";
import { toObjectId } from "../../common/utils/index.js";
import {
  ExpenseModel,
  PharmacyStockModel,
  PurchaseInvoiceModel,
  SalesInvoiceModel,
  SalesReturnModel,
  StockAdjustmentModel,
  StockBatchModel,
} from "../../DB/models/index.js";
import { startOfTodayUtc } from "./fefo.service.js";

const LOSS_ADJUSTMENT_TYPES = [
  StockAdjustmentTypeEnum.NEGATIVE,
  StockAdjustmentTypeEnum.DAMAGED,
  StockAdjustmentTypeEnum.EXPIRED,
  StockAdjustmentTypeEnum.MISSING,
  StockAdjustmentTypeEnum.STOCK_RESET,
];

const dateFilter = (field, fromDate, toDate) => {
  if (!fromDate && !toDate) return {};
  const f = {};
  if (fromDate) f.$gte = fromDate;
  if (toDate) f.$lte = toDate;
  return { [field]: f };
};

export const computeFinancialSummary = async ({
  ownerId,
  branchId,
  fromDate,
  toDate,
}) => {
  const oid = toObjectId(ownerId);
  const branchMatch = branchId ? { branchId: toObjectId(branchId) } : {};

  const [salesAgg, returnsAgg, purchasesAgg, expensesAgg, lossAgg] =
    await Promise.all([
      SalesInvoiceModel.aggregate([
        {
          $match: {
            ownerId: oid,
            ...branchMatch,
            ...dateFilter("soldAt", fromDate, toDate),
          },
        },
        {
          $group: {
            _id: null,
            grossSalesMinor: { $sum: "$subtotalMinor" },
            salesDiscountsMinor: { $sum: "$discountMinor" },
            cashSalesMinor: { $sum: "$totalMinor" },
            salesCogsMinor: { $sum: "$totalCogsMinor" },
            salesCount: { $sum: 1 },
          },
        },
      ]),
      SalesReturnModel.aggregate([
        {
          $match: {
            ownerId: oid,
            ...branchMatch,
            ...dateFilter("returnedAt", fromDate, toDate),
          },
        },
        {
          $group: {
            _id: null,
            cashRefundsMinor: { $sum: "$totalRefundMinor" },
            restockedCogsMinor: { $sum: "$restockedCogsMinor" },
            returnLossCogsMinor: { $sum: "$lossCogsMinor" },
            returnsCount: { $sum: 1 },
          },
        },
      ]),
      PurchaseInvoiceModel.aggregate([
        {
          $match: {
            ownerId: oid,
            ...branchMatch,
            status: "approved",
            ...dateFilter("invoiceDate", fromDate, toDate),
          },
        },
        {
          $group: {
            _id: null,
            totalPurchasesMinor: { $sum: "$totalMinor" },
            purchasesCount: { $sum: 1 },
          },
        },
      ]),
      ExpenseModel.aggregate([
        {
          $match: {
            ownerId: oid,
            ...branchMatch,
            status: "active",
            ...dateFilter("expenseDate", fromDate, toDate),
          },
        },
        {
          $group: {
            _id: null,
            totalExpensesMinor: { $sum: "$amountMinor" },
            expensesCount: { $sum: 1 },
          },
        },
      ]),
      StockAdjustmentModel.aggregate([
        {
          $match: {
            ownerId: oid,
            ...branchMatch,
            adjustmentType: { $in: LOSS_ADJUSTMENT_TYPES },
            ...dateFilter("createdAt", fromDate, toDate),
          },
        },
        {
          $group: {
            _id: null,
            adjustmentLossesMinor: { $sum: "$totalCostImpactMinor" },
          },
        },
      ]),
    ]);

  const s = salesAgg[0] ?? {
    grossSalesMinor: 0,
    salesDiscountsMinor: 0,
    cashSalesMinor: 0,
    salesCogsMinor: 0,
    salesCount: 0,
  };
  const r = returnsAgg[0] ?? {
    cashRefundsMinor: 0,
    restockedCogsMinor: 0,
    returnLossCogsMinor: 0,
    returnsCount: 0,
  };
  const p = purchasesAgg[0] ?? { totalPurchasesMinor: 0, purchasesCount: 0 };
  const e = expensesAgg[0] ?? { totalExpensesMinor: 0, expensesCount: 0 };
  const l = lossAgg[0] ?? { adjustmentLossesMinor: 0 };

  const netSalesRevenueMinor = s.cashSalesMinor - r.cashRefundsMinor;
  const netCogsMinor = s.salesCogsMinor - r.restockedCogsMinor;
  const grossProfitMinor = netSalesRevenueMinor - netCogsMinor;
  const inventoryLossesMinor = l.adjustmentLossesMinor;
  const netProfitMinor =
    grossProfitMinor - e.totalExpensesMinor - inventoryLossesMinor;

  return {
    grossSalesMinor: s.grossSalesMinor,
    salesDiscountsMinor: s.salesDiscountsMinor,
    cashSalesMinor: s.cashSalesMinor,
    cashRefundsMinor: r.cashRefundsMinor,
    netSalesRevenueMinor,
    cogsMinor: netCogsMinor,
    grossProfitMinor,
    totalExpensesMinor: e.totalExpensesMinor,
    inventoryLossesMinor,
    netProfitMinor,
    totalPurchasesMinor: p.totalPurchasesMinor,
    salesCount: s.salesCount,
    returnsCount: r.returnsCount,
    purchasesCount: p.purchasesCount,
    expensesCount: e.expensesCount,
  };
};

export const computeInventoryValuation = async ({
  ownerId,
  branchId,
  slowStockDays = 60,
  timezone,
}) => {
  const oid = toObjectId(ownerId);
  const branchMatch = branchId ? { branchId: toObjectId(branchId) } : {};
  const todayStart = startOfTodayUtc(timezone);
  const deadCutoff = new Date(Date.now() - slowStockDays * 86_400_000);

  const [stockVal, expiredVal, slowVal] = await Promise.all([
    PharmacyStockModel.aggregate([
      {
        $match: {
          ownerId: oid,
          ...branchMatch,
          availableQuantity: { $gt: 0 },
        },
      },
      {
        $group: {
          _id: null,
          totalQuantity: { $sum: "$availableQuantity" },
          totalValueMinor: {
            $sum: { $multiply: ["$availableQuantity", "$weightedAvgCostMinor"] },
          },
          totalRetailValueMinor: {
            $sum: { $multiply: ["$availableQuantity", "$sellingPriceMinor"] },
          },
          skuCount: { $sum: 1 },
        },
      },
    ]),
    StockBatchModel.aggregate([
      {
        $match: {
          ownerId: oid,
          ...branchMatch,
          remainingQuantity: { $gt: 0 },
          status: { $in: [BatchStatusEnum.ACTIVE, BatchStatusEnum.EXPIRED] },
          expiryDate: { $lte: todayStart },
        },
      },
      {
        $group: {
          _id: null,
          expiredQuantity: { $sum: "$remainingQuantity" },
          expiredValueMinor: {
            $sum: { $multiply: ["$remainingQuantity", "$effectiveUnitCostMinor"] },
          },
        },
      },
    ]),
    PharmacyStockModel.aggregate([
      {
        $match: {
          ownerId: oid,
          ...branchMatch,
          availableQuantity: { $gt: 0 },
          $or: [
            { lastSoldAt: { $lte: deadCutoff } },
            { lastSoldAt: null, createdAt: { $lte: deadCutoff } },
          ],
        },
      },
      {
        $group: {
          _id: null,
          slowStockQuantity: { $sum: "$availableQuantity" },
          slowStockValueMinor: {
            $sum: { $multiply: ["$availableQuantity", "$weightedAvgCostMinor"] },
          },
          slowSkuCount: { $sum: 1 },
        },
      },
    ]),
  ]);

  return {
    totalQuantity: stockVal[0]?.totalQuantity ?? 0,
    totalInventoryValueMinor: stockVal[0]?.totalValueMinor ?? 0,
    totalRetailValueMinor: stockVal[0]?.totalRetailValueMinor ?? 0,
    skuCount: stockVal[0]?.skuCount ?? 0,
    expiredQuantity: expiredVal[0]?.expiredQuantity ?? 0,
    expiredValueMinor: expiredVal[0]?.expiredValueMinor ?? 0,
    slowStockQuantity: slowVal[0]?.slowStockQuantity ?? 0,
    slowStockValueMinor: slowVal[0]?.slowStockValueMinor ?? 0,
    slowSkuCount: slowVal[0]?.slowSkuCount ?? 0,
  };
};
