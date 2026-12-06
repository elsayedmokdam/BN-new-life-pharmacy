import { RoleEnum } from "../../common/enum/index.js";
import {
  decomposeStockUnits,
  resolveEffectiveStripPriceMinor,
} from "../medicine/packaging.util.js";

/** Strictly strips sensitive cost/valuation fields for Staff responses (BR-06 / Section 7.4). */
export const serializeStockRow = (row, role) => {
  const med = row.medicineId?.brandName ? row.medicineId : null;
  const isStripBased = Boolean(med?.isStripBased);
  const stripsPerPack = isStripBased ? Math.max(2, med?.stripsPerPack ?? 1) : 1;
  const breakdown = decomposeStockUnits(
    row.availableQuantity,
    stripsPerPack,
    isStripBased,
  );
  const stripSellingPriceMinor = resolveEffectiveStripPriceMinor({
    packSellingPriceMinor: row.sellingPriceMinor ?? 0,
    stripsPerPack,
    branchStripPriceMinor: row.stripSellingPriceMinor ?? null,
    medStripPriceMinor: med?.defaultStripSellingPriceMinor ?? null,
  });

  const base = {
    _id: row._id,
    branchId: row.branchId?._id ?? row.branchId,
    branch: row.branchId?.name
      ? { _id: row.branchId._id, name: row.branchId.name }
      : undefined,
    medicineId: row.medicineId?._id ?? row.medicineId,
    medicine: med
      ? {
          _id: med._id,
          brandName: med.brandName,
          brandNameAr: med.brandNameAr,
          genericName: med.genericName,
          barcode: med.barcode,
          dosageForm: med.dosageForm,
          concentration: med.concentration,
          unitOfMeasurement: med.unitOfMeasurement,
          isStripBased,
          stripsPerPack,
          packagingType: med.packagingType ?? (isStripBased ? "strip_pack" : "whole_pack"),
        }
      : undefined,
    availableQuantity: row.availableQuantity,
    availableCompletePacks: breakdown.completePacks,
    availableLooseStrips: breakdown.looseStrips,
    isStripBased,
    stripsPerPack,
    sellingPriceMinor: row.sellingPriceMinor,
    stripSellingPriceMinor,
    nearestExpiryDate: row.nearestExpiryDate,
    lastSoldAt: row.lastSoldAt,
    minStockThreshold: row.minStockThreshold,
    stockStatus: row.stockStatus,
    updatedAt: row.updatedAt,
  };

  if (role === RoleEnum.OWNER) {
    base.weightedAvgCostMinor = row.weightedAvgCostMinor;
    base.inventoryValueMinor = row.availableQuantity * row.weightedAvgCostMinor;
    base.activeWeightedDiscountPctBps = row.activeWeightedDiscountPctBps ?? null;
    base.activeDiscountRank = row.activeDiscountRank ?? null;
  }
  return base;
};

export const serializeBatchRow = (batch, role) => {
  const med = batch.medicineId?.brandName ? batch.medicineId : null;
  const isStripBased = Boolean(med?.isStripBased);
  const stripsPerPack = isStripBased ? Math.max(2, med?.stripsPerPack ?? 1) : 1;
  const breakdown = decomposeStockUnits(
    batch.remainingQuantity,
    stripsPerPack,
    isStripBased,
  );

  const base = {
    _id: batch._id,
    branchId: batch.branchId?._id ?? batch.branchId,
    branch: batch.branchId?.name
      ? { _id: batch.branchId._id, name: batch.branchId.name }
      : undefined,
    medicineId: batch.medicineId?._id ?? batch.medicineId,
    medicine: med
      ? {
          _id: med._id,
          brandName: med.brandName,
          genericName: med.genericName,
          barcode: med.barcode,
          unitOfMeasurement: med.unitOfMeasurement,
          isStripBased,
          stripsPerPack,
          packagingType: med.packagingType ?? (isStripBased ? "strip_pack" : "whole_pack"),
        }
      : undefined,
    supplier: batch.supplierId?.name
      ? { _id: batch.supplierId._id, name: batch.supplierId.name }
      : undefined,
    purchaseInvoiceId: batch.purchaseInvoiceId,
    batchNumber: batch.batchNumber,
    originalQuantity: batch.originalQuantity,
    bonusQuantity: batch.bonusQuantity,
    remainingQuantity: batch.remainingQuantity,
    remainingCompletePacks: breakdown.completePacks,
    remainingLooseStrips: breakdown.looseStrips,
    isStripBased,
    stripsPerPack,
    expiryDate: batch.expiryDate,
    status: batch.status,
    createdAt: batch.createdAt,
  };

  if (role === RoleEnum.OWNER) {
    base.unitPurchasePriceMinor = batch.unitPurchasePriceMinor;
    base.effectiveUnitCostMinor = batch.effectiveUnitCostMinor;
    base.remainingValueMinor =
      batch.remainingQuantity * batch.effectiveUnitCostMinor;
    base.sellingPriceSnapshotMinor = batch.sellingPriceSnapshotMinor ?? null;
    base.purchaseDiscountPctBps = batch.purchaseDiscountPctBps ?? null;
    base.purchaseDiscountRank = batch.purchaseDiscountRank ?? null;
  }
  return base;
};
