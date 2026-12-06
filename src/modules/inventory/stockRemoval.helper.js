import {
  BatchStatusEnum,
  StockAdjustmentTypeEnum,
} from "../../common/enum/index.js";
import { BadRequestException } from "../../common/exceptions/index.js";

export const REMOVAL_REASON_CATEGORIES = [
  "damaged",
  "expired",
  "missing",
  "physical_correction",
  "other",
];

/**
 * Converts a user-entered removal quantity + unitType into canonical base inventory units
 * (strips for strip-based medicines, packs for whole-pack medicines).
 */
export const resolveRemovalBaseUnits = ({
  quantity,
  unitType = "base",
  isStripBased = false,
  stripsPerPack = 1,
}) => {
  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty <= 0) {
    throw BadRequestException({
      message: "Quantity to remove must be a positive integer",
    });
  }

  const normalizedUnit = String(unitType || "base").toLowerCase();
  const safeStripsPerPack = Math.max(1, Number(stripsPerPack) || 1);

  if (!isStripBased || safeStripsPerPack <= 1) {
    if (normalizedUnit === "strip") {
      throw BadRequestException({
        message: "This medicine is not configured for strip-level inventory",
      });
    }
    return {
      baseQuantity: qty,
      resolvedUnitType: normalizedUnit === "pack" ? "pack" : "base",
      stripsPerPack: 1,
    };
  }

  if (normalizedUnit === "pack") {
    return {
      baseQuantity: qty * safeStripsPerPack,
      resolvedUnitType: "pack",
      stripsPerPack: safeStripsPerPack,
    };
  }

  if (normalizedUnit === "strip" || normalizedUnit === "base") {
    return {
      baseQuantity: qty,
      resolvedUnitType: "strip",
      stripsPerPack: safeStripsPerPack,
    };
  }

  throw BadRequestException({
    message: `Unsupported unit type: ${unitType}`,
  });
};

export const mapRemovalReasonToAdjustmentType = (reasonCategory) => {
  switch (reasonCategory) {
    case "damaged":
      return StockAdjustmentTypeEnum.DAMAGED;
    case "expired":
      return StockAdjustmentTypeEnum.EXPIRED;
    case "missing":
      return StockAdjustmentTypeEnum.MISSING;
    case "physical_correction":
      return StockAdjustmentTypeEnum.PHYSICAL_CORRECTION;
    case "other":
    default:
      return StockAdjustmentTypeEnum.NEGATIVE;
  }
};

export const buildRemovalReasonText = ({ reasonCategory, reason, notes }) => {
  const labels = {
    damaged: "Damaged items",
    expired: "Expired items",
    missing: "Lost or missing stock",
    physical_correction: "Physical inventory correction",
    other: "Other",
  };
  const baseLabel = labels[reasonCategory] ?? "Stock removal";
  const detail = String(reason || "").trim();
  const extraNotes = String(notes || "").trim();
  if (reasonCategory === "other" && detail.length < 3) {
    throw BadRequestException({
      message: "A detailed explanation is required when reason is 'other'",
    });
  }
  const parts = [baseLabel];
  if (detail && detail.toLowerCase() !== baseLabel.toLowerCase()) {
    parts.push(detail);
  }
  if (extraNotes && extraNotes !== detail) {
    parts.push(extraNotes);
  }
  return parts.join(" — ").slice(0, 1000);
};

/**
 * Pure deterministic batch deduction planner respecting FEFO and expired-batch write-offs.
 */
export const planBatchDeductions = ({
  batches = [],
  removeQty,
  reasonCategory = "damaged",
  todayStart = new Date(),
  explicitBatchId = null,
}) => {
  const todayMs = new Date(todayStart).getTime();
  const positive = (batches || []).filter(
    (b) => Number(b.remainingQuantity) > 0,
  );

  let ordered = [];
  if (explicitBatchId) {
    const match = positive.find(
      (b) => String(b._id) === String(explicitBatchId),
    );
    ordered = match ? [match] : [];
  } else if (reasonCategory === "expired") {
    // Prioritize expired batches first (earliest expiry first), then active batches if requested
    const expired = positive
      .filter((b) => new Date(b.expiryDate).getTime() <= todayMs)
      .sort((a, b) => new Date(a.expiryDate) - new Date(b.expiryDate));
    const nonExpired = positive
      .filter(
        (b) =>
          b.status === BatchStatusEnum.ACTIVE &&
          new Date(b.expiryDate).getTime() > todayMs,
      )
      .sort((a, b) => new Date(a.expiryDate) - new Date(b.expiryDate));
    ordered = [...expired, ...nonExpired];
  } else {
    // Non-expired removals follow strict FEFO across active non-expired batches
    ordered = positive
      .filter(
        (b) =>
          b.status === BatchStatusEnum.ACTIVE &&
          new Date(b.expiryDate).getTime() > todayMs,
      )
      .sort((a, b) => new Date(a.expiryDate) - new Date(b.expiryDate));
  }

  let rem = removeQty;
  const plan = [];
  for (const batch of ordered) {
    if (rem <= 0) break;
    const take = Math.min(Number(batch.remainingQuantity), rem);
    const unitCostMinor = Number(
      batch.effectiveUnitCostMinor ?? batch.unitPurchasePriceMinor ?? 0,
    );
    plan.push({
      batchId: batch._id,
      batchNumber: batch.batchNumber,
      expiryDate: batch.expiryDate,
      quantity: take,
      remainingAfter: Number(batch.remainingQuantity) - take,
      unitCostMinor,
      totalCostMinor: take * unitCostMinor,
      isExpiredBatch: new Date(batch.expiryDate).getTime() <= todayMs,
    });
    rem -= take;
  }

  const totalPlanned = removeQty - rem;
  return {
    plan,
    totalPlanned,
    shortfall: rem,
    canFulfill: rem === 0,
  };
};
