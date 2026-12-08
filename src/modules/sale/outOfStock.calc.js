/**
 * Pure calculation helpers for Owner-Only Out-of-Stock Sales Confirmation.
 * - Deterministic item key resolution (inventory medicine vs reference catalog item)
 * - Verified purchase cost lookup (NEVER treats retail price as cost, NEVER assumes missing cost is 0)
 * - Exact split COGS calculation across stock-fulfilled and out-of-stock portions
 * - Exact split return accounting (never inflates stock for units originally sold without stock)
 */

export const buildOutOfStockItemKey = ({ medicineId, catalogRefId } = {}) => {
  if (medicineId) return `med:${String(medicineId)}`;
  if (catalogRefId) return `cat:${String(catalogRefId)}`;
  return "";
};

/**
 * Resolves a reliable historical/verified purchase cost per BASE inventory unit.
 * NEVER uses retail selling price or reference retail price as purchase cost.
 * Returns `{ unitCostMinor: null, source: null }` when no verified cost exists,
 * forcing the Owner to enter a cost before finalizing the sale.
 */
export const resolveReliableBaseUnitCost = ({
  stock = null,
  latestBatch = null,
  tenantMed = null,
  med = null,
  isStripBased = false,
  stripsPerPack = 1,
} = {}) => {
  const safeStrips = isStripBased ? Math.max(2, Math.trunc(stripsPerPack || 1)) : 1;

  const toBaseCost = (packCostMinor) => {
    const clean = Math.trunc(Number(packCostMinor) || 0);
    if (clean <= 0) return 0;
    if (safeStrips > 1) {
      return Math.max(1, Math.round(clean / safeStrips));
    }
    return clean;
  };

  if ((stock?.weightedAvgCostMinor ?? 0) > 0) {
    return {
      unitCostMinor: Math.trunc(stock.weightedAvgCostMinor),
      source: "branch_wac",
    };
  }

  if ((latestBatch?.effectiveUnitCostMinor ?? 0) > 0) {
    return {
      unitCostMinor: Math.trunc(latestBatch.effectiveUnitCostMinor),
      source: "branch_wac",
    };
  }

  if ((tenantMed?.defaultPurchasePriceMinor ?? 0) > 0) {
    const baseCost = toBaseCost(tenantMed.defaultPurchasePriceMinor);
    if (baseCost > 0) {
      return { unitCostMinor: baseCost, source: "tenant_default_cost" };
    }
  }

  if ((med?.defaultPurchasePriceMinor ?? 0) > 0) {
    const baseCost = toBaseCost(med.defaultPurchasePriceMinor);
    if (baseCost > 0) {
      return { unitCostMinor: baseCost, source: "medicine_default_cost" };
    }
  }

  return { unitCostMinor: null, source: null };
};

/**
 * Computes exact immutable COGS snapshots for a sale line that may be:
 * - Fully fulfilled from stock (`shortageQty === 0`)
 * - Partially fulfilled from stock + partially out-of-stock (`fulfilledQty > 0 && shortageQty > 0`)
 * - Entirely out-of-stock (`fulfilledQty === 0 && shortageQty > 0`)
 */
export const computeSplitLineCogs = ({
  fulfilledQty = 0,
  fulfilledAllocations = [],
  stockWeightedAvgCostMinor = 0,
  shortageQty = 0,
  shortageUnitCostMinor = 0,
} = {}) => {
  const safeFulfilled = Math.max(0, Math.trunc(fulfilledQty || 0));
  const safeShortage = Math.max(0, Math.trunc(shortageQty || 0));
  const totalQty = safeFulfilled + safeShortage;

  let fulfilledUnitCostMinor = 0;
  let fulfilledCogsMinor = 0;
  if (safeFulfilled > 0) {
    if ((stockWeightedAvgCostMinor ?? 0) > 0) {
      fulfilledUnitCostMinor = Math.trunc(stockWeightedAvgCostMinor);
      fulfilledCogsMinor = safeFulfilled * fulfilledUnitCostMinor;
    } else if (Array.isArray(fulfilledAllocations) && fulfilledAllocations.length > 0) {
      fulfilledCogsMinor = fulfilledAllocations.reduce(
        (sum, alloc) =>
          sum +
          Math.max(0, Math.trunc(alloc.quantity || 0)) *
            Math.max(0, Math.trunc(alloc.unitCostMinor || 0)),
        0,
      );
      fulfilledUnitCostMinor = Math.round(fulfilledCogsMinor / safeFulfilled);
    }
  }

  const safeShortageUnitCost =
    safeShortage > 0 ? Math.max(0, Math.trunc(shortageUnitCostMinor || 0)) : 0;
  const shortageCogsMinor = safeShortage * safeShortageUnitCost;
  const lineCogsMinor = fulfilledCogsMinor + shortageCogsMinor;
  const blendedUnitCostMinor =
    totalQty > 0 ? Math.round(lineCogsMinor / totalQty) : 0;

  return {
    fulfilledUnitCostMinor,
    fulfilledCogsMinor,
    shortageUnitCostMinor: safeShortage > 0 ? safeShortageUnitCost : null,
    shortageCogsMinor,
    lineCogsMinor,
    blendedUnitCostMinor,
  };
};

/**
 * Splits a sales return line accurately between units originally fulfilled from real inventory
 * and units originally sold without stock:
 * - Only `restockableUnits` may be returned to StockBatch / PharmacyStock (never inflates stock!)
 * - Both portions recover their exact historical COGS snapshot on sellable return (or record loss on damaged return).
 */
export const computeOutOfStockReturnSplit = ({
  origQuantity = 0,
  origFulfilledFromStockQty = null,
  origReturnedFromStockQty = 0,
  returnBaseUnits = 0,
  origUnitCostMinor = 0,
  origFulfilledCogsMinor = null,
  origShortageQty = 0,
  origShortageUnitCostMinor = null,
} = {}) => {
  const safeOrigQty = Math.max(1, Math.trunc(origQuantity || 1));
  const safeReturnQty = Math.max(0, Math.trunc(returnBaseUnits || 0));
  const fulfilledTotal =
    origFulfilledFromStockQty === null || origFulfilledFromStockQty === undefined
      ? Math.max(0, safeOrigQty - Math.max(0, Math.trunc(origShortageQty || 0)))
      : Math.max(0, Math.trunc(origFulfilledFromStockQty));
  const alreadyReturnedFromStock = Math.max(
    0,
    Math.trunc(origReturnedFromStockQty || 0),
  );
  const remainingStockedReturnable = Math.max(
    0,
    fulfilledTotal - alreadyReturnedFromStock,
  );

  const restockableUnits = Math.min(safeReturnQty, remainingStockedReturnable);
  const nonStockedReturnedUnits = safeReturnQty - restockableUnits;

  const fulfilledUnitCostMinor =
    fulfilledTotal > 0
      ? origFulfilledCogsMinor !== null && origFulfilledFromStockQty !== null
        ? Math.round(Math.max(0, origFulfilledCogsMinor) / fulfilledTotal)
        : Math.max(0, Math.trunc(origUnitCostMinor || 0))
      : 0;
  const shortageUnitCostMinor =
    origShortageUnitCostMinor !== null && origShortageUnitCostMinor !== undefined
      ? Math.max(0, Math.trunc(origShortageUnitCostMinor))
      : Math.max(0, Math.trunc(origUnitCostMinor || 0));

  const restockedCogsMinor = restockableUnits * fulfilledUnitCostMinor;
  const nonStockedCogsMinor = nonStockedReturnedUnits * shortageUnitCostMinor;
  const totalReturnedCogsMinor = restockedCogsMinor + nonStockedCogsMinor;

  return {
    restockableUnits,
    nonStockedReturnedUnits,
    fulfilledUnitCostMinor,
    shortageUnitCostMinor,
    restockedCogsMinor,
    nonStockedCogsMinor,
    totalReturnedCogsMinor,
  };
};
