import { TransferStatusEnum } from "../../common/enum/index.js";
import { BadRequestException } from "../../common/exceptions/index.js";

/**
 * Pure, deterministic partial/full transfer receipt calculator.
 * - Prevents over-receiving beyond remaining dispatched units
 * - Allocates received units across original dispatched batches in FEFO order
 * - Explicitly tracks open discrepancies (missing/damaged) without silently marking complete
 */
export const computeTransferReceiptPlan = ({
  transferItems = [],
  existingDiscrepancies = [],
  receiptInputs = [],
}) => {
  const inputByMedId = new Map();
  for (const row of receiptInputs) {
    const key = String(row.medicineId);
    if (inputByMedId.has(key)) {
      throw BadRequestException({
        message: `Duplicate medicineId ${key} in receive payload`,
      });
    }
    inputByMedId.set(key, {
      medicineId: key,
      receivedQuantity: Number(row.receivedQuantity) || 0,
      damagedQuantity: Number(row.damagedQuantity) || 0,
      missingQuantity: Number(row.missingQuantity) || 0,
      discrepancyReason: String(row.discrepancyReason || "").trim(),
    });
  }

  const itemPlans = [];
  const newDiscrepancies = [];
  let totalReceivedNow = 0;
  let totalDiscrepanciesNow = 0;

  for (const item of transferItems) {
    const key = String(item.medicineId?._id ?? item.medicineId);
    const inp = inputByMedId.get(key);
    const dispatched = Number(item.dispatchedQuantity ?? item.quantity ?? 0);
    const alreadyReceived = Number(item.receivedQuantity ?? 0);
    const alreadyDiscrepancy = Number(item.discrepancyQuantity ?? 0);
    const remainingOpen = Math.max(
      0,
      dispatched - alreadyReceived - alreadyDiscrepancy,
    );

    if (!inp) {
      itemPlans.push({
        medicineId: key,
        medicineNameSnapshot: item.medicineNameSnapshot,
        receivedNow: 0,
        damagedNow: 0,
        missingNow: 0,
        nextReceivedTotal: alreadyReceived,
        nextDiscrepancyTotal: alreadyDiscrepancy,
        remainingAfter: remainingOpen,
        batchReceives: [],
      });
      continue;
    }

    const accountedNow =
      inp.receivedQuantity + inp.damagedQuantity + inp.missingQuantity;
    if (accountedNow <= 0) {
      itemPlans.push({
        medicineId: key,
        medicineNameSnapshot: item.medicineNameSnapshot,
        receivedNow: 0,
        damagedNow: 0,
        missingNow: 0,
        nextReceivedTotal: alreadyReceived,
        nextDiscrepancyTotal: alreadyDiscrepancy,
        remainingAfter: remainingOpen,
        batchReceives: [],
      });
      continue;
    }

    if (accountedNow > remainingOpen) {
      throw BadRequestException({
        message: `Received + discrepancy quantity (${accountedNow}) exceeds remaining unreceived stock (${remainingOpen}) for ${item.medicineNameSnapshot}`,
      });
    }

    const discrepancyNow = inp.damagedQuantity + inp.missingQuantity;
    if (discrepancyNow > 0 && inp.discrepancyReason.length < 3) {
      throw BadRequestException({
        message: `A discrepancy reason (min 3 characters) is required for ${item.medicineNameSnapshot}`,
      });
    }

    // Allocate receivedNow across original dispatched batchAllocations in order
    let remToAllocate = inp.receivedQuantity;
    const batchReceives = [];
    for (const alloc of item.batchAllocations ?? []) {
      if (remToAllocate <= 0) break;
      const allocRem = Math.max(
        0,
        Number(alloc.quantity ?? 0) - Number(alloc.receivedQuantity ?? 0),
      );
      if (allocRem <= 0) continue;
      const take = Math.min(allocRem, remToAllocate);
      batchReceives.push({
        batchId: alloc.batchId,
        batchNumber: alloc.batchNumber,
        expiryDate: alloc.expiryDate,
        quantity: take,
        unitCostMinor: Number(
          alloc.effectiveUnitCostMinor ?? alloc.unitCostMinor ?? 0,
        ),
        unitPurchasePriceMinor: Number(
          alloc.unitPurchasePriceMinor ??
            alloc.effectiveUnitCostMinor ??
            alloc.unitCostMinor ??
            0,
        ),
        supplierId: alloc.supplierId ?? null,
        purchaseInvoiceId: alloc.purchaseInvoiceId ?? null,
        sellingPriceSnapshotMinor: alloc.sellingPriceSnapshotMinor ?? null,
        purchaseDiscountPctBps: alloc.purchaseDiscountPctBps ?? null,
        purchaseDiscountRank: alloc.purchaseDiscountRank ?? null,
      });
      remToAllocate -= take;
    }

    totalReceivedNow += inp.receivedQuantity;
    totalDiscrepanciesNow += discrepancyNow;

    if (discrepancyNow > 0) {
      newDiscrepancies.push({
        medicineId: item.medicineId?._id ?? item.medicineId,
        medicineNameSnapshot: item.medicineNameSnapshot,
        expectedQuantity: remainingOpen,
        receivedQuantity: inp.receivedQuantity,
        missingQuantity: inp.missingQuantity,
        damagedQuantity: inp.damagedQuantity,
        reason: inp.discrepancyReason,
        status: "open",
      });
    }

    itemPlans.push({
      medicineId: key,
      medicineNameSnapshot: item.medicineNameSnapshot,
      receivedNow: inp.receivedQuantity,
      damagedNow: inp.damagedQuantity,
      missingNow: inp.missingQuantity,
      nextReceivedTotal: alreadyReceived + inp.receivedQuantity,
      nextDiscrepancyTotal: alreadyDiscrepancy + discrepancyNow,
      remainingAfter: remainingOpen - accountedNow,
      batchReceives,
    });
  }

  if (totalReceivedNow === 0 && totalDiscrepanciesNow === 0) {
    throw BadRequestException({
      message:
        "At least one item must have a received or discrepancy quantity greater than zero",
    });
  }

  const hasRemainingUnits = itemPlans.some((p) => p.remainingAfter > 0);
  const hasOpenDiscrepancies =
    newDiscrepancies.length > 0 ||
    (existingDiscrepancies ?? []).some((d) => d.status === "open");

  const nextStatus =
    !hasRemainingUnits && !hasOpenDiscrepancies
      ? TransferStatusEnum.COMPLETED
      : TransferStatusEnum.PARTIALLY_RECEIVED;

  return {
    itemPlans,
    newDiscrepancies,
    totalReceivedNow,
    totalDiscrepanciesNow,
    hasRemainingUnits,
    hasOpenDiscrepancies,
    nextStatus,
  };
};
