// Single source of truth for Owner 13-Metric Financial KPIs, P&L, Liabilities, Cash Movements, and Inventory Valuation.
import {
  BatchStatusEnum,
  CashDirectionEnum,
  CashTransactionTypeEnum,
  DeductionTreatmentEnum,
  DeliveryCollectionStatusEnum,
  DeliveryStatusEnum,
  EmployeeAdjustmentStatusEnum,
  EmployeeAdjustmentTypeEnum,
  ExpenseGroupEnum,
  SaleInvoiceTypeEnum,
  SaleStatusEnum,
  StockAdjustmentTypeEnum,
} from "../../common/enum/index.js";
import { toObjectId } from "../../common/utils/index.js";
import {
  CashTransactionModel,
  EmployeeAdjustmentModel,
  ExpenseModel,
  PharmacyStockModel,
  PurchaseInvoiceModel,
  ReturnInspectionModel,
  SalesInvoiceModel,
  SalesReturnModel,
  StockAdjustmentModel,
  StockBatchModel,
  SupplierLedgerModel,
} from "../../DB/models/index.js";
import { startOfTodayUtc } from "./fefo.service.js";

const LOSS_ADJUSTMENT_TYPES = [
  StockAdjustmentTypeEnum.NEGATIVE,
  StockAdjustmentTypeEnum.DAMAGED,
  StockAdjustmentTypeEnum.EXPIRED,
  StockAdjustmentTypeEnum.MISSING,
  StockAdjustmentTypeEnum.STOCK_RESET,
];

const OPEN_DELIVERY_STATUSES = [
  DeliveryStatusEnum.PREPARING,
  DeliveryStatusEnum.OUT_FOR_DELIVERY,
  DeliveryStatusEnum.DELIVERED,
  DeliveryStatusEnum.DELIVERED_AWAITING_COLLECTION,
  DeliveryStatusEnum.RETURNED_AWAITING_RECONCILIATION,
];

const OPEN_COLLECTION_STATUSES = [
  DeliveryCollectionStatusEnum.PENDING_COLLECTION,
  DeliveryCollectionStatusEnum.PARTIALLY_COLLECTED,
  DeliveryCollectionStatusEnum.RECONCILIATION_REQUIRED,
];

const dateFilter = (field, fromDate, toDate) => {
  if (!fromDate && !toDate) return {};
  const f = {};
  if (fromDate) f.$gte = fromDate;
  if (toDate) f.$lte = toDate;
  return { [field]: f };
};

/**
 * Pure 13-metric financial summary assembler (unit-testable, zero double-counting).
 * Preserves all legacy keys (`cashSalesMinor`, `cashRefundsMinor`, `totalExpensesMinor`, `netProfitMinor`).
 */
export const assembleProfitMetrics = ({
  sales = {},
  returns = {},
  purchases = {},
  expensesByGroup = {},
  inventoryLossesMinor = 0,
  supplierOutstandingLiabilitiesMinor = 0,
  employeeOutstandingLiabilitiesMinor = 0,
  pendingDeliveryCollectionsMinor = 0,
  pendingDeliveryCount = 0,
  cashMovements = {},
}) => {
  const grossSalesMinor = sales.grossSalesMinor ?? 0;
  const salesDiscountsMinor = sales.salesDiscountsMinor ?? 0;
  const cashSalesMinor = sales.cashSalesMinor ?? 0;
  const salesCogsMinor = sales.salesCogsMinor ?? 0;
  const salesCount = sales.salesCount ?? 0;

  const salesReturnsMinor = returns.cashRefundsMinor ?? 0;
  const restockedCogsMinor = returns.restockedCogsMinor ?? 0;
  const returnsCount = returns.returnsCount ?? 0;

  const netSalesRevenueMinor = cashSalesMinor - salesReturnsMinor;
  const netCogsMinor = salesCogsMinor - restockedCogsMinor;
  const grossProfitMinor = netSalesRevenueMinor - netCogsMinor;

  const operatingExpensesMinor = expensesByGroup.operating ?? 0;
  const employeeCompensationExpensesMinor =
    expensesByGroup.employee_compensation ?? 0;
  const otherCashExpensesMinor = expensesByGroup.other ?? 0;
  const totalExpensesMinor =
    operatingExpensesMinor +
    employeeCompensationExpensesMinor +
    otherCashExpensesMinor;

  const netOperatingProfitMinor =
    grossProfitMinor - totalExpensesMinor - inventoryLossesMinor;

  const totalCashInMinor = cashMovements.totalCashInMinor ?? 0;
  const totalCashOutMinor = cashMovements.totalCashOutMinor ?? 0;
  const netCashFlowMinor = totalCashInMinor - totalCashOutMinor;

  return {
    // 1. Gross Sales (settled/completed; excludes unsettled pending deliveries & cancelled deliveries)
    grossSalesMinor,
    salesDiscountsMinor,
    cashSalesMinor,
    // 2. Sales Returns
    salesReturnsMinor,
    cashRefundsMinor: salesReturnsMinor,
    // 3. Net Sales Revenue
    netSalesRevenueMinor,
    // 4. Cost of Goods Sold (COGS)
    cogsMinor: netCogsMinor,
    // 5. Gross Profit
    grossProfitMinor,
    // 6. Operating Expenses
    operatingExpensesMinor,
    // 7. Employee Compensation Expenses (Salaries + Approved Bonuses)
    employeeCompensationExpensesMinor,
    // 8. Other Cash Expenses
    otherCashExpensesMinor,
    totalExpensesMinor,
    inventoryLossesMinor,
    // 9. Net Operating Profit (and legacy alias netProfitMinor)
    netOperatingProfitMinor,
    netProfitMinor: netOperatingProfitMinor,
    // 10. Supplier Outstanding Liabilities
    supplierOutstandingLiabilitiesMinor,
    // 11. Employee Outstanding Liabilities (approved unpaid bonuses minus salary-offset deductions)
    employeeOutstandingLiabilitiesMinor,
    // 12. Pending Delivery Collections
    pendingDeliveryCollectionsMinor,
    pendingDeliveryCount,
    // 13. Actual Cash Movements (separated from P&L accruals!)
    actualCashMovements: {
      totalCashInMinor,
      totalCashOutMinor,
      netCashFlowMinor,
      salesCashInMinor: cashMovements.salesCashInMinor ?? 0,
      collectionsCashInMinor: cashMovements.collectionsCashInMinor ?? 0,
      supplierPaymentsOutMinor: cashMovements.supplierPaymentsOutMinor ?? 0,
      payrollOutMinor: cashMovements.payrollOutMinor ?? 0,
      expensesCashOutMinor: cashMovements.expensesCashOutMinor ?? 0,
      refundsCashOutMinor: cashMovements.refundsCashOutMinor ?? 0,
    },
    // Legacy counts & purchases
    totalPurchasesMinor: purchases.totalPurchasesMinor ?? 0,
    salesCount,
    returnsCount,
    purchasesCount: purchases.purchasesCount ?? 0,
    expensesCount: expensesByGroup.count ?? 0,
  };
};

export const computeFinancialSummary = async ({
  ownerId,
  branchId,
  fromDate,
  toDate,
}) => {
  const oid = toObjectId(ownerId);
  const branchMatch = branchId ? { branchId: toObjectId(branchId) } : {};

  const [
    salesAgg,
    returnsAgg,
    restockedInspectionsAgg,
    purchasesAgg,
    expensesAgg,
    lossAgg,
    supplierLiabAgg,
    employeeLiabAgg,
    pendingDeliveryAgg,
    cashAgg,
  ] = await Promise.all([
    // Policy 1: Exclude unsettled pending deliveries & cancelled deliveries from recognized P&L sales
    SalesInvoiceModel.aggregate([
      {
        $match: {
          ownerId: oid,
          ...branchMatch,
          status: {
            $nin: [SaleStatusEnum.PENDING_DELIVERY, SaleStatusEnum.CANCELLED],
          },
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
    // Quarantined returns (including failed deliveries) approved back to sellable stock after inspection
    ReturnInspectionModel.aggregate([
      {
        $match: {
          ownerId: oid,
          ...branchMatch,
          status: "restocked_sellable",
          ...dateFilter("inspectedAt", fromDate, toDate),
        },
      },
      {
        $group: {
          _id: null,
          restockedCogsMinor: {
            $sum: { $multiply: ["$quantity", "$unitCostMinor"] },
          },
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
          _id: { $ifNull: ["$expenseGroup", ExpenseGroupEnum.OPERATING] },
          totalMinor: { $sum: "$amountMinor" },
          count: { $sum: 1 },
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
    // Point-in-time Supplier Outstanding Liabilities (from immutable ledger)
    SupplierLedgerModel.aggregate([
      {
        $match: {
          ownerId: oid,
          ...branchMatch,
        },
      },
      {
        $group: {
          _id: "$supplierId",
          payableMinor: { $sum: "$deltaMinor" },
        },
      },
      {
        $match: { payableMinor: { $gt: 0 } },
      },
      {
        $group: {
          _id: null,
          totalPayableMinor: { $sum: "$payableMinor" },
        },
      },
    ]),
    // Point-in-time Employee Outstanding Liabilities (grouped per employee so Employee B's deduction never cancels Employee A's bonus)
    EmployeeAdjustmentModel.aggregate([
      {
        $match: {
          ownerId: oid,
          ...branchMatch,
          status: EmployeeAdjustmentStatusEnum.APPROVED,
          linkedPayrollPaymentId: null,
        },
      },
      {
        $group: {
          _id: "$employeeId",
          bonusesMinor: {
            $sum: {
              $cond: [
                { $eq: ["$type", EmployeeAdjustmentTypeEnum.BONUS] },
                "$amountMinor",
                0,
              ],
            },
          },
          deductionsMinor: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ["$type", EmployeeAdjustmentTypeEnum.DEDUCTION] },
                    {
                      $ne: [
                        "$deductionTreatment",
                        DeductionTreatmentEnum.CASH_RECOVERY,
                      ],
                    },
                  ],
                },
                "$amountMinor",
                0,
              ],
            },
          },
        },
      },
      {
        $project: {
          netLiabilityMinor: {
            $max: [0, { $subtract: ["$bonusesMinor", "$deductionsMinor"] }],
          },
        },
      },
      {
        $group: {
          _id: null,
          totalLiabilityMinor: { $sum: "$netLiabilityMinor" },
        },
      },
    ]),
    // Point-in-time Pending Delivery Collections (strictly based on open collectionStatus)
    SalesInvoiceModel.aggregate([
      {
        $match: {
          ownerId: oid,
          ...branchMatch,
          invoiceType: SaleInvoiceTypeEnum.DELIVERY,
          $or: [
            { collectionStatus: { $in: OPEN_COLLECTION_STATUSES } },
            {
              collectionStatus: null,
              deliveryStatus: { $in: OPEN_DELIVERY_STATUSES },
            },
          ],
        },
      },
      {
        $group: {
          _id: null,
          pendingMinor: { $sum: "$unpaidMinor" },
          pendingCount: { $sum: 1 },
        },
      },
    ]),
    // Actual Cash Drawer Movements for the period
    CashTransactionModel.aggregate([
      {
        $match: {
          ownerId: oid,
          ...branchMatch,
          ...dateFilter("createdAt", fromDate, toDate),
        },
      },
      {
        $group: {
          _id: { direction: "$direction", type: "$type" },
          amountMinor: { $sum: "$amountMinor" },
        },
      },
    ]),
  ]);

  const expensesByGroup = {
    operating: 0,
    employee_compensation: 0,
    other: 0,
    count: 0,
  };
  for (const row of expensesAgg) {
    expensesByGroup.count += row.count ?? 0;
    if (row._id === ExpenseGroupEnum.EMPLOYEE_COMPENSATION) {
      expensesByGroup.employee_compensation += row.totalMinor ?? 0;
    } else if (row._id === ExpenseGroupEnum.OTHER) {
      expensesByGroup.other += row.totalMinor ?? 0;
    } else {
      expensesByGroup.operating += row.totalMinor ?? 0;
    }
  }

  const cashMovements = {
    totalCashInMinor: 0,
    totalCashOutMinor: 0,
    salesCashInMinor: 0,
    collectionsCashInMinor: 0,
    supplierPaymentsOutMinor: 0,
    payrollOutMinor: 0,
    expensesCashOutMinor: 0,
    refundsCashOutMinor: 0,
  };
  for (const row of cashAgg) {
    const amt = row.amountMinor ?? 0;
    const dir = row._id?.direction;
    const type = row._id?.type;
    if (dir === CashDirectionEnum.IN) cashMovements.totalCashInMinor += amt;
    if (dir === CashDirectionEnum.OUT) cashMovements.totalCashOutMinor += amt;
    if (type === CashTransactionTypeEnum.SALE) cashMovements.salesCashInMinor += amt;
    if (
      type === CashTransactionTypeEnum.CUSTOMER_COLLECTION ||
      type === CashTransactionTypeEnum.DELIVERY_COLLECTION ||
      type === CashTransactionTypeEnum.EMPLOYEE_RECOVERY
    ) {
      cashMovements.collectionsCashInMinor += amt;
    }
    if (type === CashTransactionTypeEnum.SUPPLIER_PAYMENT) {
      cashMovements.supplierPaymentsOutMinor += amt;
    }
    if (type === CashTransactionTypeEnum.EMPLOYEE_PAYROLL) {
      cashMovements.payrollOutMinor += amt;
    }
    if (type === CashTransactionTypeEnum.EXPENSE) {
      cashMovements.expensesCashOutMinor += amt;
    }
    if (
      type === CashTransactionTypeEnum.REFUND ||
      type === CashTransactionTypeEnum.DELIVERY_COLLECTION_REVERSAL
    ) {
      cashMovements.refundsCashOutMinor += amt;
    }
  }

  const employeeOutstandingLiabilitiesMinor =
    employeeLiabAgg[0]?.totalLiabilityMinor ?? 0;

  const baseReturns = returnsAgg[0] ?? {};
  const inspectionRestockedCogs =
    restockedInspectionsAgg[0]?.restockedCogsMinor ?? 0;
  const combinedReturns = {
    ...baseReturns,
    restockedCogsMinor:
      (baseReturns.restockedCogsMinor ?? 0) + inspectionRestockedCogs,
  };

  return assembleProfitMetrics({
    sales: salesAgg[0],
    returns: combinedReturns,
    purchases: purchasesAgg[0],
    expensesByGroup,
    inventoryLossesMinor: lossAgg[0]?.adjustmentLossesMinor ?? 0,
    supplierOutstandingLiabilitiesMinor:
      supplierLiabAgg[0]?.totalPayableMinor ?? 0,
    employeeOutstandingLiabilitiesMinor,
    pendingDeliveryCollectionsMinor: pendingDeliveryAgg[0]?.pendingMinor ?? 0,
    pendingDeliveryCount: pendingDeliveryAgg[0]?.pendingCount ?? 0,
    cashMovements,
  });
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
        $lookup: {
          from: "medicines",
          localField: "medicineId",
          foreignField: "_id",
          pipeline: [
            {
              $project: {
                isStripBased: 1,
                stripsPerPack: 1,
                defaultStripSellingPriceMinor: 1,
              },
            },
          ],
          as: "med",
        },
      },
      { $unwind: { path: "$med", preserveNullAndEmptyArrays: true } },
      {
        $addFields: {
          unitRetailPriceMinor: {
            $cond: [
              {
                $and: [
                  { $eq: ["$med.isStripBased", true] },
                  { $gt: [{ $ifNull: ["$med.stripsPerPack", 1] }, 1] },
                ],
              },
              {
                $ifNull: [
                  "$stripSellingPriceMinor",
                  {
                    $ifNull: [
                      "$med.defaultStripSellingPriceMinor",
                      {
                        $round: [
                          {
                            $divide: [
                              { $ifNull: ["$sellingPriceMinor", 0] },
                              { $ifNull: ["$med.stripsPerPack", 1] },
                            ],
                          },
                          0,
                        ],
                      },
                    ],
                  },
                ],
              },
              { $ifNull: ["$sellingPriceMinor", 0] },
            ],
          },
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
            $sum: { $multiply: ["$availableQuantity", "$unitRetailPriceMinor"] },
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
