// FEFO (First Expired, First Out) batch allocation & branch stock synchronization inside ACID transactions.
import { DateTime } from "luxon";
import { BatchStatusEnum } from "../../common/enum/index.js";
import { BadRequestException } from "../../common/exceptions/index.js";
import { BUSINESS_TIMEZONE } from "../../config.js";
import { PharmacyStockModel, StockBatchModel } from "../../DB/models/index.js";
import { computeStockStatus } from "./costing.calc.js";
import { classifyDiscountRank } from "./medicineRank.calc.js";

export const startOfTodayUtc = (timezone = BUSINESS_TIMEZONE) =>
  DateTime.now().setZone(timezone).startOf("day").toJSDate();

/**
 * Evaluates near-expiry status across eligible FEFO batches (already sorted by earliest expiry,
 * active, remainingQuantity > 0, and non-expired).
 */
export const evaluateNearExpiry = (
  eligibleBatches = [],
  thresholdDays = 90,
  timezone = BUSINESS_TIMEZONE,
) => {
  const safeThreshold = Math.max(1, Number(thresholdDays) || 90);
  const todayStart = DateTime.now().setZone(timezone || BUSINESS_TIMEZONE).startOf("day");

  const annotated = (eligibleBatches || [])
    .filter((b) => (b?.remainingQuantity ?? 0) > 0 && b?.expiryDate)
    .map((b) => {
      const expDay = DateTime.fromJSDate(new Date(b.expiryDate), {
        zone: timezone || BUSINESS_TIMEZONE,
      }).startOf("day");
      const daysUntilExpiry = Math.max(0, Math.round(expDay.diff(todayStart, "days").days));
      return {
        _id: b._id,
        batchNumber: b.batchNumber,
        expiryDate: b.expiryDate,
        remainingQuantity: b.remainingQuantity,
        daysUntilExpiry,
        isNearExpiry: daysUntilExpiry > 0 && daysUntilExpiry <= safeThreshold,
      };
    });

  const nearest = annotated[0] ?? null;
  return {
    nearestEligibleBatch: nearest,
    daysUntilExpiry: nearest?.daysUntilExpiry ?? null,
    isNearExpiry: Boolean(nearest?.isNearExpiry),
    nearExpiryThresholdDays: safeThreshold,
    eligibleBatches: annotated,
  };
};

/**
 * Allocates `requestedQty` across non-expired active batches ordered by earliest expiryDate (FEFO).
 * Atomically decrements each batch inside `session`. Throws 400 if insufficient non-expired stock.
 */
export const allocateFefoBatches = async ({
  session,
  ownerId,
  branchId,
  medicineId,
  medicineName,
  requestedQty,
  timezone = BUSINESS_TIMEZONE,
}) => {
  const todayStart = startOfTodayUtc(timezone);

  const batches = await StockBatchModel.find({
    ownerId,
    branchId,
    medicineId,
    status: BatchStatusEnum.ACTIVE,
    remainingQuantity: { $gt: 0 },
    expiryDate: { $gt: todayStart },
  })
    .sort({ expiryDate: 1, createdAt: 1, _id: 1 })
    .session(session);

  let remaining = requestedQty;
  const allocations = [];

  for (const batch of batches) {
    if (remaining <= 0) break;
    const take = Math.min(batch.remainingQuantity, remaining);
    const updated = await StockBatchModel.findOneAndUpdate(
      {
        _id: batch._id,
        remainingQuantity: { $gte: take },
        status: BatchStatusEnum.ACTIVE,
      },
      {
        $inc: { remainingQuantity: -take },
        ...(batch.remainingQuantity - take === 0
          ? { $set: { status: BatchStatusEnum.DEPLETED } }
          : {}),
      },
      { new: true, session },
    );
    if (!updated) {
      throw BadRequestException({
        message: `Concurrent stock update for ${medicineName ?? "medicine"}, please retry`,
      });
    }
    allocations.push({
      batchId: batch._id,
      batchNumber: batch.batchNumber,
      expiryDate: batch.expiryDate,
      quantity: take,
      unitCostMinor: batch.effectiveUnitCostMinor,
      effectiveUnitCostMinor: batch.effectiveUnitCostMinor,
      unitPurchasePriceMinor: batch.unitPurchasePriceMinor,
      supplierId: batch.supplierId ?? null,
      purchaseInvoiceId: batch.purchaseInvoiceId ?? null,
      sellingPriceSnapshotMinor: batch.sellingPriceSnapshotMinor ?? null,
      purchaseDiscountPctBps: batch.purchaseDiscountPctBps ?? null,
      purchaseDiscountRank: batch.purchaseDiscountRank ?? null,
    });
    remaining -= take;
  }

  if (remaining > 0) {
    const available = requestedQty - remaining;
    throw BadRequestException({
      message: `Insufficient non-expired stock for ${medicineName ?? "medicine"} (requested ${requestedQty}, available ${available})`,
    });
  }

  return allocations;
};

/**
 * Atomically allocates UP TO `requestedQty` across non-expired active batches ordered by FEFO.
 * Used exclusively by the Owner-confirmed out-of-stock sales path:
 * - Deducts ONLY real available stock (never creates negative remainingQuantity)
 * - Never fabricates batches for the shortage portion
 * - Returns exact `{ allocations, fulfilledQuantity, shortageQuantity }`
 */
export const allocateFefoBatchesUpToAvailable = async ({
  session,
  ownerId,
  branchId,
  medicineId,
  medicineName,
  requestedQty,
  timezone = BUSINESS_TIMEZONE,
}) => {
  const todayStart = startOfTodayUtc(timezone);

  const batches = await StockBatchModel.find({
    ownerId,
    branchId,
    medicineId,
    status: BatchStatusEnum.ACTIVE,
    remainingQuantity: { $gt: 0 },
    expiryDate: { $gt: todayStart },
  })
    .sort({ expiryDate: 1, createdAt: 1, _id: 1 })
    .session(session);

  let remaining = requestedQty;
  const allocations = [];

  for (const batch of batches) {
    if (remaining <= 0) break;
    let take = Math.min(batch.remainingQuantity, remaining);
    let updated = await StockBatchModel.findOneAndUpdate(
      {
        _id: batch._id,
        remainingQuantity: { $gte: take },
        status: BatchStatusEnum.ACTIVE,
      },
      {
        $inc: { remainingQuantity: -take },
        ...(batch.remainingQuantity - take === 0
          ? { $set: { status: BatchStatusEnum.DEPLETED } }
          : {}),
      },
      { new: true, session },
    );

    if (!updated) {
      // Re-check live batch inside session if another concurrent transaction just consumed part of it
      const fresh = await StockBatchModel.findOne({
        _id: batch._id,
        status: BatchStatusEnum.ACTIVE,
        remainingQuantity: { $gt: 0 },
      }).session(session);
      if (!fresh) continue;
      take = Math.min(fresh.remainingQuantity, remaining);
      updated = await StockBatchModel.findOneAndUpdate(
        {
          _id: fresh._id,
          remainingQuantity: { $gte: take },
          status: BatchStatusEnum.ACTIVE,
        },
        {
          $inc: { remainingQuantity: -take },
          ...(fresh.remainingQuantity - take === 0
            ? { $set: { status: BatchStatusEnum.DEPLETED } }
            : {}),
        },
        { new: true, session },
      );
      if (!updated) {
        throw BadRequestException({
          message: `Concurrent stock update for ${medicineName ?? "medicine"}, please retry`,
        });
      }
    }

    allocations.push({
      batchId: batch._id,
      batchNumber: batch.batchNumber,
      expiryDate: batch.expiryDate,
      quantity: take,
      unitCostMinor: batch.effectiveUnitCostMinor,
      effectiveUnitCostMinor: batch.effectiveUnitCostMinor,
      unitPurchasePriceMinor: batch.unitPurchasePriceMinor,
      supplierId: batch.supplierId ?? null,
      purchaseInvoiceId: batch.purchaseInvoiceId ?? null,
      sellingPriceSnapshotMinor: batch.sellingPriceSnapshotMinor ?? null,
      purchaseDiscountPctBps: batch.purchaseDiscountPctBps ?? null,
      purchaseDiscountRank: batch.purchaseDiscountRank ?? null,
    });
    remaining -= take;
  }

  const fulfilledQuantity = requestedQty - remaining;
  return {
    allocations,
    fulfilledQuantity,
    shortageQuantity: remaining,
  };
};

/**
 * Read-only FEFO batch allocation preview using the EXACT same eligibility criteria
 * as `allocateFefoBatches` (active, remainingQuantity > 0, non-expired, earliest expiry first).
 * NEVER mutates stock or batches.
 */
export const previewFefoBatches = async ({
  ownerId,
  branchId,
  medicineId,
  requestedQty = 1,
  timezone = BUSINESS_TIMEZONE,
}) => {
  const todayStart = startOfTodayUtc(timezone);

  const [eligibleBatches, expiredAgg] = await Promise.all([
    StockBatchModel.find({
      ownerId,
      branchId,
      medicineId,
      status: BatchStatusEnum.ACTIVE,
      remainingQuantity: { $gt: 0 },
      expiryDate: { $gt: todayStart },
    })
      .select("_id batchNumber expiryDate remainingQuantity status")
      .sort({ expiryDate: 1, createdAt: 1, _id: 1 })
      .lean(),
    StockBatchModel.aggregate([
      {
        $match: {
          ownerId,
          branchId,
          medicineId,
          remainingQuantity: { $gt: 0 },
          expiryDate: { $lte: todayStart },
        },
      },
      { $group: { _id: null, expiredQty: { $sum: "$remainingQuantity" } } },
    ]),
  ]);

  let remaining = Math.max(1, requestedQty);
  const previewAllocations = [];
  let totalAvailable = 0;

  for (const batch of eligibleBatches) {
    totalAvailable += batch.remainingQuantity;
    if (remaining > 0) {
      const take = Math.min(batch.remainingQuantity, remaining);
      previewAllocations.push({
        batchId: batch._id,
        batchNumber: batch.batchNumber,
        expiryDate: batch.expiryDate,
        quantity: take,
        remainingAfter: batch.remainingQuantity - take,
      });
      remaining -= take;
    }
  }

  return {
    availableQuantity: totalAvailable,
    expiredStockQuantity: expiredAgg[0]?.expiredQty ?? 0,
    canFulfill: totalAvailable >= requestedQty,
    eligibleBatches: eligibleBatches.map((b) => ({
      _id: b._id,
      batchNumber: b.batchNumber,
      expiryDate: b.expiryDate,
      remainingQuantity: b.remainingQuantity,
    })),
    previewAllocations,
  };
};

/** Recomputes nearest active expiry date and stockStatus on `pharmacy_stock`. */
export const refreshStockSummary = async ({
  session,
  ownerId,
  branchId,
  medicineId,
  timezone = BUSINESS_TIMEZONE,
}) => {
  const todayStart = startOfTodayUtc(timezone);
  const [agg] = await StockBatchModel.aggregate([
    {
      $match: {
        ownerId,
        branchId,
        medicineId,
        status: BatchStatusEnum.ACTIVE,
        remainingQuantity: { $gt: 0 },
        expiryDate: { $gt: todayStart },
      },
    },
    {
      $group: {
        _id: null,
        totalQty: { $sum: "$remainingQuantity" },
        totalCostMinor: {
          $sum: {
            $multiply: [
              "$remainingQuantity",
              { $ifNull: ["$effectiveUnitCostMinor", "$unitPurchasePriceMinor"] },
            ],
          },
        },
        nearestExpiryDate: { $min: "$expiryDate" },
        weightedDiscountNum: {
          $sum: {
            $cond: [
              { $ne: [{ $ifNull: ["$purchaseDiscountPctBps", null] }, null] },
              { $multiply: ["$remainingQuantity", "$purchaseDiscountPctBps"] },
              0,
            ],
          },
        },
        rankedQty: {
          $sum: {
            $cond: [
              { $ne: [{ $ifNull: ["$purchaseDiscountPctBps", null] }, null] },
              "$remainingQuantity",
              0,
            ],
          },
        },
      },
    },
  ]).session(session ?? null);

  const stock = await PharmacyStockModel.findOne({
    ownerId,
    branchId,
    medicineId,
  }).session(session ?? null);
  if (!stock) return null;

  const availableQuantity = agg?.totalQty ?? 0;
  stock.availableQuantity = availableQuantity;
  stock.nearestExpiryDate = agg?.nearestExpiryDate ?? null;
  stock.stockStatus = computeStockStatus(
    availableQuantity,
    stock.minStockThreshold,
  );
  if (availableQuantity === 0) {
    stock.weightedAvgCostMinor = 0;
  } else if (agg && typeof agg.totalCostMinor === "number") {
    stock.weightedAvgCostMinor = Math.round(agg.totalCostMinor / availableQuantity);
  }

  if (agg && agg.rankedQty > 0) {
    const avgBps = Math.round(agg.weightedDiscountNum / agg.rankedQty);
    stock.activeWeightedDiscountPctBps = avgBps;
    stock.activeDiscountRank = classifyDiscountRank(avgBps);
  } else {
    stock.activeWeightedDiscountPctBps = null;
    stock.activeDiscountRank = null;
  }

  await stock.save({ session });
  return stock;
};
