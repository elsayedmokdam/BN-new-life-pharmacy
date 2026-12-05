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
 * Validates and resolves Barcode Scanner medicine pricing in integer minor units (piasters)
 * and basis points (100 = 1.00%).
 *
 * Supports:
 * 1. Percentage (%) mode: sellingPriceMinor + pharmacistDiscountPctBps -> derives pharmacistDiscountMinor & unitPurchasePriceMinor.
 * 2. Fixed Amount (EGP) mode: sellingPriceMinor + pharmacistDiscountMinor -> derives unitPurchasePriceMinor & discountPctBps.
 * 3. Direct Purchase Price: sellingPriceMinor + unitPurchasePriceMinor -> derives pharmacistDiscountMinor & discountPctBps.
 *
 * Rules:
 * - sellingPriceMinor is required and must be > 0.
 * - At least one of unitPurchasePriceMinor, pharmacistDiscountMinor, or pharmacistDiscountPctBps must be provided.
 * - unitPurchasePriceMinor must be > 0 and <= sellingPriceMinor.
 * - pharmacistDiscountMinor must be >= 0 and < sellingPriceMinor.
 * - pharmacistDiscountPctBps (when provided) must be integer in [0, 9999] (0% <= pct < 100%).
 * - Any supplied combination must be strictly consistent.
 */
export const validateScannerItemPricing = ({
  sellingPriceMinor,
  unitPurchasePriceMinor,
  pharmacistDiscountMinor,
  pharmacistDiscountType,
  pharmacistDiscountPctBps,
}) => {
  if (
    sellingPriceMinor === undefined ||
    sellingPriceMinor === null ||
    !Number.isSafeInteger(sellingPriceMinor) ||
    sellingPriceMinor <= 0
  ) {
    throw BadRequestException({
      message: "Selling price is required and must be greater than zero",
    });
  }

  const hasPurchase =
    unitPurchasePriceMinor !== undefined && unitPurchasePriceMinor !== null;
  const hasDiscountAmount =
    pharmacistDiscountMinor !== undefined && pharmacistDiscountMinor !== null;
  const hasDiscountPct =
    pharmacistDiscountPctBps !== undefined && pharmacistDiscountPctBps !== null;

  if (!hasPurchase && !hasDiscountAmount && !hasDiscountPct) {
    throw BadRequestException({
      message:
        "Either Purchase Price or Discount must be provided for scanned medicines",
    });
  }

  if (hasPurchase && !Number.isSafeInteger(unitPurchasePriceMinor)) {
    throw BadRequestException({
      message: "Purchase price must be a valid minor-unit integer",
    });
  }
  if (hasDiscountAmount && !Number.isSafeInteger(pharmacistDiscountMinor)) {
    throw BadRequestException({
      message: "Discount amount must be a valid minor-unit integer",
    });
  }
  if (hasDiscountPct && !Number.isSafeInteger(pharmacistDiscountPctBps)) {
    throw BadRequestException({
      message: "Discount percentage must be a valid basis-points integer",
    });
  }

  if (hasDiscountPct && pharmacistDiscountPctBps < 0) {
    throw BadRequestException({
      message: "Discount percentage cannot be negative",
    });
  }
  if (hasDiscountPct && pharmacistDiscountPctBps > 10000) {
    throw BadRequestException({
      message: "Discount percentage cannot exceed 100%",
    });
  }
  if (hasDiscountPct && pharmacistDiscountPctBps === 10000) {
    throw BadRequestException({
      message: "Discount percentage must be less than 100%",
    });
  }

  if (hasDiscountAmount && pharmacistDiscountMinor < 0) {
    throw BadRequestException({
      message: "Discount cannot be negative",
    });
  }
  if (hasDiscountAmount && pharmacistDiscountMinor > sellingPriceMinor) {
    throw BadRequestException({
      message: "Discount cannot exceed selling price",
    });
  }
  if (hasPurchase && unitPurchasePriceMinor > sellingPriceMinor) {
    throw BadRequestException({
      message: "Purchase price cannot exceed selling price",
    });
  }

  const isPercentPrimary =
    pharmacistDiscountType === DiscountTypeEnum.PERCENT ||
    (hasDiscountPct && !hasPurchase && !hasDiscountAmount);

  let resolvedPurchaseMinor;
  let resolvedDiscountMinor;
  let resolvedDiscountPctBps;

  if (isPercentPrimary && hasDiscountPct) {
    resolvedDiscountMinor = percentOf(
      sellingPriceMinor,
      pharmacistDiscountPctBps,
    );
    resolvedPurchaseMinor = sellingPriceMinor - resolvedDiscountMinor;
    resolvedDiscountPctBps = pharmacistDiscountPctBps;

    if (
      hasDiscountAmount &&
      pharmacistDiscountMinor !== resolvedDiscountMinor
    ) {
      throw BadRequestException({
        message:
          "Discount amount is inconsistent with selling price and discount percentage",
      });
    }
    if (hasPurchase && unitPurchasePriceMinor !== resolvedPurchaseMinor) {
      throw BadRequestException({
        message:
          "Purchase price is inconsistent with selling price and discount percentage",
      });
    }
  } else {
    resolvedPurchaseMinor = hasPurchase
      ? unitPurchasePriceMinor
      : sellingPriceMinor - pharmacistDiscountMinor;
    resolvedDiscountMinor = hasDiscountAmount
      ? pharmacistDiscountMinor
      : sellingPriceMinor - unitPurchasePriceMinor;

    resolvedDiscountPctBps = Number(
      (BigInt(resolvedDiscountMinor) * 10000n + BigInt(sellingPriceMinor) / 2n) /
        BigInt(sellingPriceMinor),
    );

    if (
      hasDiscountPct &&
      pharmacistDiscountPctBps !== resolvedDiscountPctBps
    ) {
      throw BadRequestException({
        message:
          "Discount percentage is inconsistent with selling price and discount amount",
      });
    }
  }

  if (resolvedDiscountMinor < 0) {
    throw BadRequestException({
      message: "Discount cannot be negative",
    });
  }
  if (resolvedPurchaseMinor <= 0) {
    throw BadRequestException({
      message: "Purchase price must be greater than zero",
    });
  }
  if (resolvedPurchaseMinor > sellingPriceMinor) {
    throw BadRequestException({
      message: "Purchase price cannot exceed selling price",
    });
  }
  if (resolvedDiscountMinor >= sellingPriceMinor) {
    throw BadRequestException({
      message: "Discount must be less than selling price",
    });
  }
  if (resolvedPurchaseMinor + resolvedDiscountMinor !== sellingPriceMinor) {
    throw BadRequestException({
      message:
        "Purchase price and discount are inconsistent with selling price (Purchase Price + Discount must equal Selling Price)",
    });
  }

  return {
    sellingPriceMinor,
    unitPurchasePriceMinor: resolvedPurchaseMinor,
    pharmacistDiscountMinor: resolvedDiscountMinor,
    pharmacistDiscountType:
      pharmacistDiscountType === DiscountTypeEnum.PERCENT
        ? DiscountTypeEnum.PERCENT
        : DiscountTypeEnum.AMOUNT,
    discountPctBps: resolvedDiscountPctBps,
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
