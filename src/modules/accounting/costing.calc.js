// Pure pharmaceutical costing, weighted average cost (WAC), discount, return & handover math.
import {
  DiscrepancyStatusEnum,
  DiscountTypeEnum,
  StockStatusEnum,
} from "../../common/enum/index.js";
import { BadRequestException } from "../../common/exceptions/index.js";
import { divRoundHalfUp, percentOf } from "./money.js";

/**
 * Computes net purchase line total and effective unit cost accounting for
 * purchase price, percent/flat discount, and bonus quantities.
 */
export const computePurchaseLine = ({
  quantity,
  bonusQuantity = 0,
  unitPurchasePriceMinor,
  discountType = DiscountTypeEnum.PERCENT,
  discountValue = 0,
  stripsPerPack = 1,
}) => {
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    throw BadRequestException({ message: "Purchase quantity must be at least 1" });
  }
  if (!Number.isSafeInteger(bonusQuantity) || bonusQuantity < 0) {
    throw BadRequestException({ message: "Bonus quantity cannot be negative" });
  }
  if (!Number.isSafeInteger(unitPurchasePriceMinor) || unitPurchasePriceMinor < 0) {
    throw BadRequestException({ message: "Purchase price must be a non-negative integer" });
  }
  const effectiveStripsPerPack = Math.max(1, Math.trunc(Number(stripsPerPack) || 1));

  // Financial invoice total is STRICTLY per purchased package (NEVER multiplied by stripsPerPack)
  const lineGrossTotalMinor = quantity * unitPurchasePriceMinor;
  let lineDiscountMinor = 0;
  if (discountType === DiscountTypeEnum.PERCENT) {
    if (discountValue < 0 || discountValue > 10000) {
      throw BadRequestException({ message: "Discount percentage cannot exceed 100%" });
    }
    lineDiscountMinor = percentOf(lineGrossTotalMinor, discountValue);
  } else {
    if (discountValue < 0 || discountValue > lineGrossTotalMinor) {
      throw BadRequestException({ message: "Discount amount cannot exceed line gross total" });
    }
    lineDiscountMinor = discountValue;
  }

  const lineNetTotalMinor = lineGrossTotalMinor - lineDiscountMinor;
  const totalReceivedQty = quantity + bonusQuantity;
  const receivedBaseUnits = totalReceivedQty * effectiveStripsPerPack;
  // Effective unit cost is per BASE inventory unit (per strip for strip-based medicines; per pack for non-strip)
  const effectiveUnitCostMinor = divRoundHalfUp(lineNetTotalMinor, receivedBaseUnits);

  return {
    lineGrossTotalMinor,
    lineDiscountMinor,
    lineNetTotalMinor,
    totalReceivedQty,
    stripsPerPackSnapshot: effectiveStripsPerPack,
    receivedBaseUnits,
    effectiveUnitCostMinor,
  };
};

/**
 * Weighted Average Cost (WAC) formula (UD-01):
 *   newAvg = roundHalfUp((oldQty * oldAvg + incomingTotalCost) / (oldQty + incomingQty))
 */
export const computeWeightedAverageCost = ({
  existingQty,
  existingAvgCostMinor,
  incomingQty,
  incomingTotalCostMinor,
}) => {
  const newQty = existingQty + incomingQty;
  if (newQty <= 0) return 0;
  const existingValue = BigInt(Math.max(0, existingQty)) * BigInt(Math.max(0, existingAvgCostMinor));
  const incomingValue = BigInt(Math.max(0, incomingTotalCostMinor));
  const totalValue = existingValue + incomingValue;
  const denom = BigInt(newQty);
  return Number((totalValue + denom / 2n) / denom);
};

/** Computes stock status badge from available quantity & threshold. */
export const computeStockStatus = (availableQuantity, minStockThreshold = 10) => {
  if (availableQuantity <= 0) return StockStatusEnum.OUT_OF_STOCK;
  if (availableQuantity <= minStockThreshold) return StockStatusEnum.LOW_STOCK;
  return StockStatusEnum.IN_STOCK;
};

/** Computes proportional cash refund for returned quantity respecting original discounts. */
export const computeReturnLineRefund = ({
  origLineTotalMinor,
  origQuantity,
  returnQuantity,
}) => {
  if (returnQuantity < 1 || returnQuantity > origQuantity) {
    throw BadRequestException({ message: "Invalid return quantity" });
  }
  const num = BigInt(origLineTotalMinor) * BigInt(returnQuantity);
  const den = BigInt(origQuantity);
  return Number((num + den / 2n) / den);
};

/**
 * Blind Cash Handover expected cash & discrepancy calculation (Section 9.3).
 * Expected = Opening + Cash Sales + Cash Deposits - Cash Refunds - Cash Expenses - Cash Withdrawals
 */
export const computeHandoverReconciliation = ({
  openingCashMinor,
  cashSalesTotalMinor = 0,
  cashCollectionsTotalMinor = 0,
  cashDepositsTotalMinor = 0,
  cashRefundsTotalMinor = 0,
  cashExpensesTotalMinor = 0,
  cashWithdrawalsTotalMinor = 0,
  actualCashMinor,
}) => {
  const expectedCashMinor =
    openingCashMinor +
    cashSalesTotalMinor +
    cashCollectionsTotalMinor +
    cashDepositsTotalMinor -
    cashRefundsTotalMinor -
    cashExpensesTotalMinor -
    cashWithdrawalsTotalMinor;
  const differenceMinor = actualCashMinor - expectedCashMinor;
  const discrepancyStatus =
    differenceMinor > 0
      ? DiscrepancyStatusEnum.SURPLUS
      : differenceMinor < 0
        ? DiscrepancyStatusEnum.SHORTAGE
        : DiscrepancyStatusEnum.BALANCED;
  return { expectedCashMinor, differenceMinor, discrepancyStatus };
};
