// Pure supplier purchase discount ranking (Diamond / Gold / Silver / Bronze).
// Uses exact integer basis-points arithmetic (100 bps = 1.00%) with zero float drift.
import { MedicineRankEnum } from "../../common/enum/index.js";
import { divRoundHalfUp } from "./money.js";

/**
 * Exact approved boundaries (basis points: 4000 = 40.00%, 3000 = 30.00%, 2000 = 20.00%):
 * - > 40%              -> Diamond (ألماسي)
 * - >= 30% and <= 40%  -> Gold (ذهبي)
 * - >= 20% and < 30%   -> Silver (فضي)
 * - < 20%              -> Bronze (برونزي)
 */
export const classifyDiscountRank = (discountPctBps) => {
  if (
    discountPctBps === null ||
    discountPctBps === undefined ||
    !Number.isFinite(Number(discountPctBps))
  ) {
    return null;
  }
  const bps = Math.round(Number(discountPctBps));
  if (bps > 4000) return MedicineRankEnum.DIAMOND;
  if (bps >= 3000) return MedicineRankEnum.GOLD;
  if (bps >= 2000) return MedicineRankEnum.SILVER;
  return MedicineRankEnum.BRONZE;
};

/**
 * Computes effective pack purchase cost accounting for paid + free bonus quantities:
 *   effectivePackCostMinor = roundHalfUp(lineNetTotalMinor / (paidQuantity + bonusQuantity))
 * and effective supplier discount % off validated selling price:
 *   discountPct = ((sellingPrice - effectivePackCost) / sellingPrice) * 100
 *
 * Returns null discount/rank safely when sellingPriceMinor is missing or <= 0.
 */
export const computePurchaseItemDiscountRank = ({
  sellingPriceMinor,
  lineNetTotalMinor,
  quantity,
  bonusQuantity = 0,
  unitPurchasePriceMinor = null,
}) => {
  const paidQty = Math.max(0, Math.trunc(Number(quantity) || 0));
  const bonusQty = Math.max(0, Math.trunc(Number(bonusQuantity) || 0));
  const totalPacks = paidQty + bonusQty;

  let effectivePackCostMinor = null;
  if (
    totalPacks > 0 &&
    lineNetTotalMinor !== null &&
    lineNetTotalMinor !== undefined &&
    Number.isFinite(Number(lineNetTotalMinor)) &&
    Number(lineNetTotalMinor) >= 0
  ) {
    effectivePackCostMinor = divRoundHalfUp(
      Math.round(Number(lineNetTotalMinor)),
      totalPacks,
    );
  } else if (
    unitPurchasePriceMinor !== null &&
    unitPurchasePriceMinor !== undefined &&
    Number.isFinite(Number(unitPurchasePriceMinor)) &&
    Number(unitPurchasePriceMinor) >= 0
  ) {
    effectivePackCostMinor = Math.round(Number(unitPurchasePriceMinor));
  }

  const sellMinor =
    sellingPriceMinor !== null &&
    sellingPriceMinor !== undefined &&
    Number.isFinite(Number(sellingPriceMinor))
      ? Math.round(Number(sellingPriceMinor))
      : 0;

  if (sellMinor <= 0 || effectivePackCostMinor === null) {
    return {
      effectivePackCostMinor,
      discountPctBps: null,
      discountPct: null,
      rank: null,
    };
  }

  const diff = BigInt(sellMinor - effectivePackCostMinor);
  const denom = BigInt(sellMinor);
  let discountPctBps;
  if (diff >= 0n) {
    discountPctBps = Number((diff * 10000n + denom / 2n) / denom);
  } else {
    // Purchase cost exceeded selling price -> negative discount (Bronze)
    discountPctBps = -Number(((-diff) * 10000n + denom / 2n) / denom);
  }

  return {
    effectivePackCostMinor,
    discountPctBps,
    discountPct: Number((discountPctBps / 100).toFixed(2)),
    rank: classifyDiscountRank(discountPctBps),
  };
};

/**
 * Computes quantity-weighted active-stock discount % and rank across active
 * non-expired batches without overwriting historical batch records.
 */
export const computeWeightedActiveStockRank = (batches = []) => {
  let weightedSum = 0n;
  let totalQty = 0n;

  for (const b of batches) {
    const qty = Math.max(0, Math.trunc(Number(b?.remainingQuantity) || 0));
    if (qty <= 0) continue;
    const bps = b?.purchaseDiscountPctBps;
    if (bps === null || bps === undefined || !Number.isFinite(Number(bps))) {
      continue;
    }
    weightedSum += BigInt(qty) * BigInt(Math.round(Number(bps)));
    totalQty += BigInt(qty);
  }

  if (totalQty <= 0n) {
    return { activeWeightedDiscountPctBps: null, activeDiscountRank: null };
  }

  let avgBps;
  if (weightedSum >= 0n) {
    avgBps = Number((weightedSum + totalQty / 2n) / totalQty);
  } else {
    avgBps = -Number(((-weightedSum) + totalQty / 2n) / totalQty);
  }

  return {
    activeWeightedDiscountPctBps: avgBps,
    activeDiscountRank: classifyDiscountRank(avgBps),
  };
};
