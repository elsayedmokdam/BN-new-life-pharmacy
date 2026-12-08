import { RoleEnum } from "../../common/enum/index.js";

/** Strips COGS and Gross Profit fields from Staff-facing sales responses (BR-13). */
export const serializeSale = (sale, items = [], role) => {
  const base = {
    _id: sale._id,
    invoiceNumber: sale.invoiceNumber,
    customerId: sale.customerId ?? null,
    customer: sale.customerSnapshot ?? null,
    branchId: sale.branchId?._id ?? sale.branchId,
    branch: sale.branchId?.name
      ? {
          _id: sale.branchId._id,
          name: sale.branchId.name,
          address: sale.branchId.address,
          phone: sale.branchId.phone,
          receiptHeader: sale.branchId.receiptHeader,
          receiptFooter: sale.branchId.receiptFooter,
        }
      : undefined,
    shiftId: sale.shiftId,
    paymentMethod: sale.paymentMethod,
    payments: sale.payments ?? [],
    paymentStatus: sale.paymentStatus ?? "paid",
    paidMinor: sale.paidMinor ?? sale.totalMinor,
    creditAppliedMinor: sale.creditAppliedMinor ?? 0,
    unpaidMinor: sale.unpaidMinor ?? 0,
    overpaymentCreditMinor: sale.overpaymentCreditMinor ?? 0,
    subtotalMinor: sale.subtotalMinor,
    discountMinor: sale.discountMinor,
    invoiceDiscountType: sale.invoiceDiscountType ?? "amount",
    invoiceDiscountValue: sale.invoiceDiscountValue ?? 0,
    invoiceDiscountAmountMinor: sale.invoiceDiscountAmountMinor ?? 0,
    discountReason: sale.discountReason ?? null,
    discountApprovedBy: sale.discountApprovedBy ?? null,
    totalMinor: sale.totalMinor,
    cashReceivedMinor: sale.cashReceivedMinor,
    changeReturnedMinor: sale.changeReturnedMinor,
    status: sale.status,
    invoiceType: sale.invoiceType ?? "immediate",
    deliveryStatus: sale.deliveryStatus ?? null,
    collectionStatus:
      sale.collectionStatus ??
      (sale.invoiceType === "delivery"
        ? (sale.unpaidMinor ?? 0) === 0 &&
          (sale.deliveryStatus === "completed" ||
            sale.deliveryStatus === "cancelled" ||
            sale.deliveryStatus === "returned" ||
            sale.status === "completed" ||
            sale.status === "fully_returned")
          ? "fully_collected"
          : (sale.deliveryRiderShortageMinor ?? 0) > 0
            ? "reconciliation_required"
            : (sale.paidMinor ?? 0) > 0 && (sale.unpaidMinor ?? 0) > 0
              ? "partially_collected"
              : "pending_collection"
        : null),
    stockDeducted: sale.stockDeducted ?? true,
    stockDeductedAt: sale.stockDeductedAt ?? sale.soldAt ?? null,
    hasOutOfStockItems: Boolean(sale.hasOutOfStockItems),
    outOfStockApprovedBy: sale.outOfStockApprovedBy ?? null,
    outOfStockConfirmedAt: sale.outOfStockConfirmedAt ?? null,
    dispatchedAt: sale.dispatchedAt ?? null,
    dispatchedBy: sale.dispatchedBy?.fullName
      ? { _id: sale.dispatchedBy._id, fullName: sale.dispatchedBy.fullName }
      : (sale.dispatchedBy ?? null),
    returnedValueMinor: sale.returnedValueMinor ?? 0,
    settledUnpaidDebtMinor: sale.settledUnpaidDebtMinor ?? 0,
    deliveryAssigneeId: sale.deliveryAssigneeId ?? null,
    deliveryAssignee: sale.deliveryAssigneeSnapshot ?? null,
    deliveryAddress: sale.deliveryAddress ?? null,
    deliveryPhone: sale.deliveryPhone ?? null,
    deliveryFeeMinor: sale.deliveryFeeMinor ?? 0,
    deliveryNotes: sale.deliveryNotes ?? null,
    deliveryTimeline: sale.deliveryTimeline ?? [],
    deliverySettledAt: sale.deliverySettledAt ?? null,
    deliveryCancelledAt: sale.deliveryCancelledAt ?? null,
    deliveryCancelReason: sale.deliveryCancelReason ?? null,
    deliveryShortfallAttribution: sale.deliveryShortfallAttribution ?? null,
    deliveryRiderShortageMinor: sale.deliveryRiderShortageMinor ?? 0,
    notes: sale.notes,
    cashier: sale.cashierId?.fullName
      ? { _id: sale.cashierId._id, fullName: sale.cashierId.fullName }
      : undefined,
    cashierId: sale.cashierId?._id ?? sale.cashierId,
    soldAt: sale.soldAt,
    createdAt: sale.createdAt,
  };

  if (role === RoleEnum.OWNER) {
    base.totalCogsMinor = sale.totalCogsMinor;
    base.grossProfitMinor = sale.grossProfitMinor;
  }

  if (items.length) {
    base.items = items.map((it) => {
      const fulfilledQty =
        it.fulfilledFromStockQuantity === null ||
        it.fulfilledFromStockQuantity === undefined
          ? Math.max(0, (it.quantity ?? 0) - (it.shortageQuantity ?? 0))
          : it.fulfilledFromStockQuantity;
      const row = {
        _id: it._id,
        medicineId: it.medicineId?._id ?? it.medicineId ?? null,
        catalogRefId: it.catalogRefId?._id ?? it.catalogRefId ?? null,
        medicineName: it.medicineNameSnapshot,
        barcode: it.medicineId?.barcode,
        scannedBarcode: it.scannedBarcode,
        packageUnit: it.packageUnit,
        conversionFactor: it.conversionFactor ?? 1,
        saleUnit: it.saleUnit ?? "pack",
        saleQuantity: it.saleQuantity ?? it.quantity,
        stripsPerPackSnapshot: it.stripsPerPackSnapshot ?? 1,
        saleUnitPriceMinor: it.saleUnitPriceMinor ?? it.unitSellingPriceMinor,
        quantity: it.quantity,
        returnedQuantity: it.returnedQuantity,
        remainingReturnable: Math.max(
          0,
          (it.quantity ?? 0) - (it.returnedQuantity ?? 0),
        ),
        soldWithoutStock: Boolean(it.soldWithoutStock),
        fulfilledFromStockQuantity: fulfilledQty,
        shortageQuantity: it.shortageQuantity ?? 0,
        unitSellingPriceMinor: it.unitSellingPriceMinor,
        discountMinor: it.discountMinor,
        lineTotalMinor: it.lineTotalMinor,
        batchAllocations: (it.batchAllocations ?? []).map((b) => ({
          batchId: b.batchId,
          batchNumber: b.batchNumber,
          expiryDate: b.expiryDate,
          quantity: b.quantity,
          ...(role === RoleEnum.OWNER ? { unitCostMinor: b.unitCostMinor } : {}),
        })),
      };
      if (role === RoleEnum.OWNER) {
        row.unitCostMinor = it.unitCostMinor;
        row.lineCogsMinor = it.lineCogsMinor;
        if (it.fulfilledCogsMinor !== null && it.fulfilledCogsMinor !== undefined) {
          row.fulfilledCogsMinor = it.fulfilledCogsMinor;
        }
        if (
          it.shortageUnitCostMinor !== null &&
          it.shortageUnitCostMinor !== undefined
        ) {
          row.shortageUnitCostMinor = it.shortageUnitCostMinor;
        }
        if ((it.shortageCogsMinor ?? 0) > 0) {
          row.shortageCogsMinor = it.shortageCogsMinor;
        }
        if (it.shortageCostSource) {
          row.shortageCostSource = it.shortageCostSource;
        }
      }
      return row;
    });
  }

  return base;
};

export const serializeReturn = (ret, items = [], role) => {
  const base = {
    _id: ret._id,
    returnNumber: ret.returnNumber,
    salesInvoiceId: ret.salesInvoiceId?._id ?? ret.salesInvoiceId,
    salesInvoiceNumber: ret.salesInvoiceId?.invoiceNumber,
    branchId: ret.branchId?._id ?? ret.branchId,
    branch: ret.branchId?.name
      ? { _id: ret.branchId._id, name: ret.branchId.name }
      : undefined,
    shiftId: ret.shiftId,
    customerId: ret.customerId ?? null,
    paymentMethod: ret.paymentMethod,
    refundPayments: ret.refundPayments ?? [],
    customerCreditMinor: ret.customerCreditMinor ?? 0,
    refundMethodOverridden: Boolean(ret.refundMethodOverridden),
    refundOverrideReason: ret.refundOverrideReason ?? null,
    totalRefundMinor: ret.totalRefundMinor,
    reason: ret.reason,
    processedBy: ret.processedBy?.fullName
      ? { _id: ret.processedBy._id, fullName: ret.processedBy.fullName }
      : ret.processedBy,
    returnedAt: ret.returnedAt,
  };

  if (role === RoleEnum.OWNER) {
    base.restockedCogsMinor = ret.restockedCogsMinor;
    base.lossCogsMinor = ret.lossCogsMinor;
  }

  if (items.length) {
    base.items = items.map((it) => ({
      _id: it._id,
      salesInvoiceItemId: it.salesInvoiceItemId,
      medicineId: it.medicineId?._id ?? it.medicineId,
      medicineName: it.medicineId?.brandName,
      quantity: it.quantity,
      returnUnit: it.returnUnit ?? "pack",
      returnUnitQuantity: it.returnUnitQuantity ?? it.quantity,
      condition: it.condition,
      refundAmountMinor: it.refundAmountMinor,
      ...(role === RoleEnum.OWNER ? { unitCostMinor: it.unitCostMinor } : {}),
    }));
  }

  return base;
};
