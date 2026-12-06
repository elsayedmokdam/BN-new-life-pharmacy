/**
 * Idempotent migration script: backfills purchase discount % & Diamond/Gold/Silver/Bronze
 * rank snapshots onto existing `purchase_invoice_items`, `stock_batches`, and
 * `pharmacy_stock` without modifying any immutable historical ledger/movement collections.
 *
 * Usage: npm run migrate:batch-ranks
 */
import mongoose from "mongoose";
import { connectDB } from "../connection.db.js";
import { BatchStatusEnum } from "../../common/enum/index.js";
import {
  MedicineModel,
  PharmacyStockModel,
  PurchaseInvoiceItemModel,
  StockBatchModel,
} from "../models/index.js";
import {
  classifyDiscountRank,
  computePurchaseItemDiscountRank,
} from "../../modules/accounting/medicineRank.calc.js";

const run = async () => {
  await connectDB();
  console.log("[migrate:batch-ranks] Starting idempotent backfill...");

  // 1. Backfill PurchaseInvoiceItemModel rows missing purchaseDiscountRank
  const items = await PurchaseInvoiceItemModel.find({
    purchaseDiscountRank: null,
  })
    .select(
      "_id ownerId branchId medicineId quantity bonusQuantity lineNetTotalMinor unitPurchasePriceMinor sellingPriceMinor createdBatchId",
    )
    .lean();

  const medIds = [...new Set(items.map((i) => String(i.medicineId)))];
  const meds = medIds.length
    ? await MedicineModel.find({ _id: { $in: medIds } })
        .select("_id defaultSellingPriceMinor")
        .lean()
    : [];
  const medSellMap = new Map(
    meds.map((m) => [String(m._id), m.defaultSellingPriceMinor ?? 0]),
  );

  const itemOps = [];
  const batchOps = [];

  for (const item of items) {
    const sellPrice =
      item.sellingPriceMinor && item.sellingPriceMinor > 0
        ? item.sellingPriceMinor
        : (medSellMap.get(String(item.medicineId)) ?? 0);
    if (!sellPrice || sellPrice <= 0) continue;

    const rankInfo = computePurchaseItemDiscountRank({
      sellingPriceMinor: sellPrice,
      lineNetTotalMinor: item.lineNetTotalMinor,
      quantity: item.quantity,
      bonusQuantity: item.bonusQuantity ?? 0,
      unitPurchasePriceMinor: item.unitPurchasePriceMinor,
    });
    if (!rankInfo.rank) continue;

    itemOps.push({
      updateOne: {
        filter: { _id: item._id, purchaseDiscountRank: null },
        update: {
          $set: {
            effectiveDiscountPctBps: rankInfo.discountPctBps,
            purchaseDiscountRank: rankInfo.rank,
          },
        },
      },
    });

    if (item.createdBatchId) {
      batchOps.push({
        updateOne: {
          filter: { _id: item.createdBatchId, purchaseDiscountRank: null },
          update: {
            $set: {
              sellingPriceSnapshotMinor: sellPrice,
              purchaseDiscountPctBps: rankInfo.discountPctBps,
              purchaseDiscountRank: rankInfo.rank,
            },
          },
        },
      });
    }
  }

  if (itemOps.length) {
    await PurchaseInvoiceItemModel.bulkWrite(itemOps, { ordered: false });
  }
  if (batchOps.length) {
    await StockBatchModel.bulkWrite(batchOps, { ordered: false });
  }

  // 2. Recompute active-stock weighted ranks on PharmacyStockModel
  const now = new Date();
  const activeAgg = await StockBatchModel.aggregate([
    {
      $match: {
        status: BatchStatusEnum.ACTIVE,
        remainingQuantity: { $gt: 0 },
        expiryDate: { $gt: now },
        purchaseDiscountPctBps: { $ne: null },
      },
    },
    {
      $group: {
        _id: {
          ownerId: "$ownerId",
          branchId: "$branchId",
          medicineId: "$medicineId",
        },
        weightedNum: {
          $sum: { $multiply: ["$remainingQuantity", "$purchaseDiscountPctBps"] },
        },
        totalQty: { $sum: "$remainingQuantity" },
      },
    },
  ]);

  const stockOps = activeAgg
    .filter((r) => r.totalQty > 0)
    .map((r) => {
      const avgBps = Math.round(r.weightedNum / r.totalQty);
      return {
        updateOne: {
          filter: {
            ownerId: r._id.ownerId,
            branchId: r._id.branchId,
            medicineId: r._id.medicineId,
          },
          update: {
            $set: {
              activeWeightedDiscountPctBps: avgBps,
              activeDiscountRank: classifyDiscountRank(avgBps),
            },
          },
        },
      };
    });

  if (stockOps.length) {
    await PharmacyStockModel.bulkWrite(stockOps, { ordered: false });
  }

  console.log(
    `[migrate:batch-ranks] Done. PurchaseItems=${itemOps.length}, StockBatches=${batchOps.length}, PharmacyStock=${stockOps.length}`,
  );
};

run()
  .then(() => mongoose.disconnect())
  .catch((err) => {
    console.error("[migrate:batch-ranks] Failed:", err);
    process.exitCode = 1;
    return mongoose.disconnect();
  });
