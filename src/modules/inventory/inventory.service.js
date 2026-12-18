import {
  ActivityActionEnum,
  BatchStatusEnum,
  BranchStatusEnum,
  NotificationTypeEnum,
  RoleEnum,
  StockAdjustmentTypeEnum,
  StockMovementTypeEnum,
  isBranchScopedRole,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from "../../common/exceptions/index.js";
import { compare } from "../../common/security/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { runInTransaction } from "../../common/services/db.transaction.js";
import { notifyOwner } from "../../common/services/notification.service.js";
import {
  buildMeta,
  combineDateTime,
  escapeRegex,
  parsePagination,
  toObjectId,
} from "../../common/utils/index.js";
import {
  MedicineBarcodeModel,
  MedicineModel,
  PharmacyModel,
  PharmacyStockModel,
  StockAdjustmentModel,
  StockBatchModel,
  StockMovementModel,
  UserModel,
} from "../../DB/models/index.js";
import {
  allowedBranchFilter,
  assertBranchAccess,
} from "../../middleware/authorization.middleware.js";
import {
  computeStockStatus,
  computeWeightedAverageCost,
} from "../accounting/costing.calc.js";
import {
  refreshStockSummary,
  startOfTodayUtc,
} from "../accounting/fefo.service.js";
import {
  isInventoryForecastingEnabledForOwner,
  listForecasts,
  recalculateForecastsForOwner,
  scheduleForecastRecalculation,
} from "./forecasting.service.js";
import { parseScannedBarcode } from "../medicine/barcode.parser.js";
import { buildBarcodeMatchClause } from "../medicine/barcodeSearch.service.js";
import { getTenantSettings } from "../settings/settings.service.js";
import {
  serializeBatchRow,
  serializeStockRow,
} from "./inventory.serializer.js";
import {
  buildRemovalReasonText,
  mapRemovalReasonToAdjustmentType,
  planBatchDeductions,
  resolveRemovalBaseUnits,
} from "./stockRemoval.helper.js";

const NEGATIVE_TYPES = new Set([
  StockAdjustmentTypeEnum.NEGATIVE,
  StockAdjustmentTypeEnum.DAMAGED,
  StockAdjustmentTypeEnum.EXPIRED,
  StockAdjustmentTypeEnum.MISSING,
]);

export const listInventory = async (query, user) => {
  const p = parsePagination(query, {
    sortable: [
      "availableQuantity",
      "sellingPriceMinor",
      "nearestExpiryDate",
      "lastSoldAt",
      "updatedAt",
    ],
    defaultSort: "updatedAt:desc",
    maxLimit: 100,
  });

  const filter = { ownerId: user.ownerId };
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) filter.branchId = branchScope;
  if (query.stockStatus) filter.stockStatus = query.stockStatus;

  if (query.search) {
    const s = query.search.trim();
    const rx = new RegExp(escapeRegex(s), "i");
    const bcClause = buildBarcodeMatchClause("barcode", s);
    const alt = bcClause
      ? await MedicineBarcodeModel.find({
          ...bcClause,
          isActive: { $ne: false },
          $or: [{ ownerId: null }, { ownerId: user.ownerId }],
        })
          .select("medicineId")
          .limit(100)
          .lean()
      : [];
    const meds = await MedicineModel.find({
      $and: [
        {
          $or: [
            { scope: "global", ownerId: null },
            { scope: "tenant", ownerId: user.ownerId },
          ],
        },
        {
          $or: [
            { brandName: rx },
            { brandNameAr: rx },
            { genericName: rx },
            { activeIngredient: rx },
            ...(bcClause ? [bcClause] : []),
            ...(alt.length ? [{ _id: { $in: alt.map((a) => a.medicineId) } }] : []),
          ],
        },
      ],
    })
      .select("_id")
      .limit(500)
      .lean();
    filter.medicineId = { $in: meds.map((m) => m._id) };
  }

  const [rows, total] = await Promise.all([
    PharmacyStockModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate(
        "medicineId",
        "brandName brandNameAr genericName barcode dosageForm concentration unitOfMeasurement isStripBased stripsPerPack packagingType defaultStripSellingPriceMinor",
      )
      .lean(),
    PharmacyStockModel.countDocuments(filter),
  ]);

  return {
    count: rows.length,
    data: rows.map((r) => serializeStockRow(r, user.role)),
    meta: buildMeta({ ...p, total }),
  };
};

/**
 * Cross-branch availability search (BR-06):
 * Staff & Owner can see medicine availability across ALL active branches of their ownerId
 * with ZERO purchase cost or financial exposure.
 */
export const searchCrossBranchAvailability = async (query, user) => {
  const activeBranches = await PharmacyModel.find({
    ownerId: user.ownerId,
    status: BranchStatusEnum.ACTIVE,
  })
    .select("name address phone")
    .sort({ name: 1 })
    .lean();

  let medicineIds = [];
  if (query.medicineId) {
    medicineIds = [toObjectId(query.medicineId)];
  } else if (query.barcode || query.search) {
    const s = (query.barcode ?? query.search).trim();
    const rx = new RegExp(escapeRegex(s), "i");
    const bcClause = buildBarcodeMatchClause("barcode", s);
    const alt = bcClause
      ? await MedicineBarcodeModel.find({
          ...bcClause,
          isActive: { $ne: false },
          $or: [{ ownerId: null }, { ownerId: user.ownerId }],
        })
          .select("medicineId")
          .limit(50)
          .lean()
      : [];
    const meds = await MedicineModel.find({
      $and: [
        {
          $or: [
            { scope: "global", ownerId: null },
            { scope: "tenant", ownerId: user.ownerId },
          ],
        },
        {
          $or: [
            ...(bcClause ? [bcClause] : []),
            { brandName: rx },
            { brandNameAr: rx },
            { genericName: rx },
            { alternativeNames: rx },
            { activeIngredient: rx },
            { concentration: rx },
            ...(alt.length ? [{ _id: { $in: alt.map((a) => a.medicineId) } }] : []),
          ],
        },
      ],
    })
      .select("brandName brandNameAr genericName barcode concentration dosageForm")
      .limit(20)
      .lean();
    medicineIds = meds.map((m) => m._id);
  } else {
    return [];
  }

  if (!medicineIds.length) return [];

  const todayStart = startOfTodayUtc();
  const branchIds = activeBranches.map((b) => b._id);

  const [meds, stocks, expiredAgg] = await Promise.all([
    MedicineModel.find({
      _id: { $in: medicineIds },
      $or: [
        { scope: "global", ownerId: null },
        { scope: "tenant", ownerId: user.ownerId },
      ],
    })
      .select(
        "brandName brandNameAr genericName barcode concentration dosageForm defaultSellingPriceMinor",
      )
      .lean(),
    PharmacyStockModel.find({
      ownerId: user.ownerId,
      branchId: { $in: branchIds },
      medicineId: { $in: medicineIds },
    }).lean(),
    StockBatchModel.aggregate([
      {
        $match: {
          ownerId: user.ownerId,
          branchId: { $in: branchIds },
          medicineId: { $in: medicineIds },
          remainingQuantity: { $gt: 0 },
          expiryDate: { $lte: todayStart },
        },
      },
      {
        $group: {
          _id: { medicineId: "$medicineId", branchId: "$branchId" },
          expiredQty: { $sum: "$remainingQuantity" },
        },
      },
    ]),
  ]);

  const stockKey = new Map(
    stocks.map((s) => [`${s.medicineId}:${s.branchId}`, s]),
  );
  const expiredKey = new Map(
    expiredAgg.map((e) => [
      `${e._id.medicineId}:${e._id.branchId}`,
      e.expiredQty,
    ]),
  );

  return meds.map((m) => {
    const branches = activeBranches.map((b) => {
      const st = stockKey.get(`${m._id}:${b._id}`);
      const avail = st?.availableQuantity ?? 0;
      const expiredQty = expiredKey.get(`${m._id}:${b._id}`) ?? 0;
      let status = st?.stockStatus ?? "out_of_stock";
      if (avail === 0 && expiredQty > 0) status = "expired_only";
      return {
        branchId: b._id,
        branchName: b.name,
        address: b.address,
        phone: b.phone,
        availableQuantity: avail,
        expiredStockQuantity: expiredQty,
        sellingPriceMinor:
          st?.sellingPriceMinor ?? m.defaultSellingPriceMinor ?? 0,
        nearestExpiryDate: st?.nearestExpiryDate ?? null,
        stockStatus: status,
      };
    });
    return {
      medicineId: m._id,
      brandName: m.brandName,
      brandNameAr: m.brandNameAr ?? null,
      genericName: m.genericName,
      barcode: m.barcode,
      concentration: m.concentration,
      dosageForm: m.dosageForm,
      totalAcrossBranches: branches.reduce(
        (acc, b) => acc + b.availableQuantity,
        0,
      ),
      branches,
    };
  });
};

export const updateStockThreshold = async (stockId, input, user, ip) => {
  const stock = await PharmacyStockModel.findOne({
    _id: stockId,
    ownerId: user.ownerId,
  });
  if (!stock) throw NotFoundException({ message: "Stock record not found" });
  await assertBranchAccess(user, stock.branchId);

  if (input.minStockThreshold !== undefined) {
    stock.minStockThreshold = input.minStockThreshold;
  }
  if (input.suggestedReorderQty !== undefined) {
    stock.suggestedReorderQty = input.suggestedReorderQty;
  }
  stock.stockStatus = computeStockStatus(
    stock.availableQuantity,
    stock.minStockThreshold,
  );
  await stock.save();

  await logActivity({
    ownerId: user.ownerId,
    branchId: stock.branchId,
    userId: user._id,
    action: ActivityActionEnum.STOCK_ADJUSTED,
    entityType: "PharmacyStock",
    entityId: stock._id,
    metadata: {
      minStockThreshold: stock.minStockThreshold,
      suggestedReorderQty: stock.suggestedReorderQty,
    },
    ipAddress: ip,
  });

  return serializeStockRow(stock.toObject(), user.role);
};

export const listBatches = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["expiryDate", "remainingQuantity", "createdAt"],
    defaultSort: "expiryDate:asc",
    maxLimit: 100,
  });

  const filter = { ownerId: user.ownerId };
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) filter.branchId = branchScope;
  if (query.medicineId) filter.medicineId = query.medicineId;
  if (query.status) filter.status = query.status;

  const todayStart = startOfTodayUtc();
  if (query.expiredOnly === "true") {
    filter.expiryDate = { $lte: todayStart };
    filter.remainingQuantity = { $gt: 0 };
  } else if (query.expiringWithinDays) {
    const end = new Date(
      todayStart.getTime() + query.expiringWithinDays * 86_400_000,
    );
    filter.expiryDate = { $gt: todayStart, $lte: end };
    filter.remainingQuantity = { $gt: 0 };
  }

  const [rows, total] = await Promise.all([
    StockBatchModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate(
        "medicineId",
        "brandName genericName barcode unitOfMeasurement isStripBased stripsPerPack packagingType",
      )
      .populate("supplierId", "name")
      .lean(),
    StockBatchModel.countDocuments(filter),
  ]);

  return {
    count: rows.length,
    data: rows.map((b) => serializeBatchRow(b, user.role)),
    meta: buildMeta({ ...p, total }),
  };
};

export const listMovements = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "type"],
    defaultSort: "createdAt:desc",
  });
  const filter = { ownerId: user.ownerId };
  if (query.branchId) filter.branchId = query.branchId;
  if (query.medicineId) filter.medicineId = query.medicineId;
  if (query.type) filter.type = query.type;
  if (query.from || query.to) {
    filter.createdAt = {};
    if (query.from) filter.createdAt.$gte = combineDateTime(query.from);
    if (query.to) filter.createdAt.$lte = combineDateTime(query.to, "23:59");
  }

  const [rows, total] = await Promise.all([
    StockMovementModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate("medicineId", "brandName barcode")
      .populate("performedBy", "fullName")
      .lean(),
    StockMovementModel.countDocuments(filter),
  ]);

  return { count: rows.length, data: rows, meta: buildMeta({ ...p, total }) };
};

export const createStockAdjustment = async (input, user, ip) => {
  await assertBranchAccess(user, input.branchId, { requireActive: true });

  const med = await MedicineModel.findOne({
    _id: input.medicineId,
    $or: [
      { scope: "global", ownerId: null },
      { scope: "tenant", ownerId: user.ownerId },
    ],
  }).lean();
  if (!med) throw NotFoundException({ message: "Medicine not found" });

  if (
    NEGATIVE_TYPES.has(input.adjustmentType) &&
    input.quantityDelta > 0
  ) {
    throw BadRequestException({
      message: `${input.adjustmentType} adjustment must have a negative quantityDelta`,
    });
  }
  if (
    input.adjustmentType === StockAdjustmentTypeEnum.POSITIVE &&
    input.quantityDelta < 0
  ) {
    throw BadRequestException({
      message: "Positive adjustment must have a positive quantityDelta",
    });
  }

  const settings = await getTenantSettings(user.ownerId);

  const result = await runInTransaction(async (session) => {
    let stock = await PharmacyStockModel.findOne({
      ownerId: user.ownerId,
      branchId: input.branchId,
      medicineId: med._id,
    }).session(session);

    const balanceBefore = stock?.availableQuantity ?? 0;
    const isExpiredWriteOff =
      input.adjustmentType === StockAdjustmentTypeEnum.EXPIRED ||
      Boolean(input.batchId);

    if (input.quantityDelta < 0 && !isExpiredWriteOff) {
      if (balanceBefore + input.quantityDelta < 0) {
        throw BadRequestException({
          message: `Adjustment would result in negative stock (current: ${balanceBefore})`,
        });
      }
    }

    let targetBatch = null;
    let unitCostMinor = stock?.weightedAvgCostMinor ?? med.defaultPurchasePriceMinor ?? 0;
    const affectedBatches = [];
    let totalCostImpactMinor = 0;

    if (input.quantityDelta > 0) {
      unitCostMinor = input.unitCostMinor ?? unitCostMinor;
      if (input.batchId) {
        targetBatch = await StockBatchModel.findOneAndUpdate(
          {
            _id: input.batchId,
            ownerId: user.ownerId,
            branchId: input.branchId,
            medicineId: med._id,
          },
          {
            $inc: { remainingQuantity: input.quantityDelta },
            $set: { status: BatchStatusEnum.ACTIVE },
          },
          { new: true, session },
        );
        if (!targetBatch)
          throw NotFoundException({ message: "Target batch not found" });
      } else {
        const exp = input.expiryDate
          ? combineDateTime(input.expiryDate)
          : new Date(Date.now() + 365 * 86_400_000);
        const [newBatch] = await StockBatchModel.create(
          [
            {
              ownerId: user.ownerId,
              branchId: input.branchId,
              medicineId: med._id,
              batchNumber: input.batchNumber ?? `ADJ-${Date.now()}`,
              unitPurchasePriceMinor: unitCostMinor,
              effectiveUnitCostMinor: unitCostMinor,
              originalQuantity: input.quantityDelta,
              bonusQuantity: 0,
              remainingQuantity: input.quantityDelta,
              expiryDate: exp,
              status: BatchStatusEnum.ACTIVE,
              createdBy: user._id,
            },
          ],
          { session },
        );
        targetBatch = newBatch;
      }

      const newWac = computeWeightedAverageCost({
        existingQty: balanceBefore,
        existingAvgCostMinor: stock?.weightedAvgCostMinor ?? 0,
        incomingQty: input.quantityDelta,
        incomingTotalCostMinor: input.quantityDelta * unitCostMinor,
      });

      if (!stock) {
        [stock] = await PharmacyStockModel.create(
          [
            {
              ownerId: user.ownerId,
              branchId: input.branchId,
              medicineId: med._id,
              availableQuantity: input.quantityDelta,
              weightedAvgCostMinor: newWac,
              sellingPriceMinor: med.defaultSellingPriceMinor ?? 0,
              minStockThreshold: settings.defaultMinStockThreshold ?? 10,
              stockStatus: computeStockStatus(
                input.quantityDelta,
                settings.defaultMinStockThreshold ?? 10,
              ),
            },
          ],
          { session },
        );
      } else {
        stock.availableQuantity = balanceBefore + input.quantityDelta;
        stock.weightedAvgCostMinor = newWac;
        await stock.save({ session });
      }
      affectedBatches.push({
        batchId: targetBatch._id,
        batchNumber: targetBatch.batchNumber,
        expiryDate: targetBatch.expiryDate,
        quantity: input.quantityDelta,
        unitCostMinor,
        totalCostMinor: input.quantityDelta * unitCostMinor,
      });
    } else {
      // Negative delta — atomic per-batch deduction supporting FEFO and expired-batch write-offs
      const removeQty = Math.abs(input.quantityDelta);
      const todayStart = startOfTodayUtc(settings.timezone);
      const candidateBatches = await StockBatchModel.find({
        ownerId: user.ownerId,
        branchId: input.branchId,
        medicineId: med._id,
        remainingQuantity: { $gt: 0 },
        ...(input.batchId ? { _id: input.batchId } : {}),
      })
        .sort({ expiryDate: 1, createdAt: 1, _id: 1 })
        .session(session)
        .lean();

      const { plan, canFulfill, totalPlanned } = planBatchDeductions({
        batches: candidateBatches,
        removeQty,
        reasonCategory:
          input.adjustmentType === StockAdjustmentTypeEnum.EXPIRED
            ? "expired"
            : "damaged",
        todayStart,
        explicitBatchId: input.batchId ?? null,
      });

      if (!canFulfill) {
        throw BadRequestException({
          message: input.batchId
            ? `Target batch does not have enough remaining quantity (available: ${totalPlanned})`
            : `Insufficient batch quantities to deduct (requested: ${removeQty}, available: ${totalPlanned})`,
        });
      }

      for (const step of plan) {
        const nextStatus =
          step.remainingAfter === 0
            ? input.adjustmentType === StockAdjustmentTypeEnum.EXPIRED ||
              step.isExpiredBatch
              ? BatchStatusEnum.EXPIRED
              : BatchStatusEnum.DEPLETED
            : undefined;
        const updatedBatch = await StockBatchModel.findOneAndUpdate(
          {
            _id: step.batchId,
            ownerId: user.ownerId,
            branchId: input.branchId,
            medicineId: med._id,
            remainingQuantity: { $gte: step.quantity },
          },
          {
            $inc: { remainingQuantity: -step.quantity },
            ...(nextStatus ? { $set: { status: nextStatus } } : {}),
          },
          { new: true, session },
        );
        if (!updatedBatch) {
          throw BadRequestException({
            message: "Concurrent stock update detected. Please retry.",
          });
        }
        targetBatch = targetBatch ?? updatedBatch;
        affectedBatches.push({
          batchId: updatedBatch._id,
          batchNumber: updatedBatch.batchNumber,
          expiryDate: updatedBatch.expiryDate,
          quantity: step.quantity,
          unitCostMinor: step.unitCostMinor,
          totalCostMinor: step.totalCostMinor,
        });
        totalCostImpactMinor += step.totalCostMinor;
      }

      unitCostMinor =
        removeQty > 0 ? Math.round(totalCostImpactMinor / removeQty) : unitCostMinor;
    }

    const updatedStock = await refreshStockSummary({
      session,
      ownerId: user.ownerId,
      branchId: toObjectId(input.branchId),
      medicineId: med._id,
      timezone: settings.timezone,
    });
    const balanceAfter = updatedStock?.availableQuantity ?? Math.max(0, balanceBefore + input.quantityDelta);

    const [adj] = await StockAdjustmentModel.create(
      [
        {
          ownerId: user.ownerId,
          branchId: input.branchId,
          medicineId: med._id,
          batchId: targetBatch?._id,
          adjustmentType: input.adjustmentType,
          quantityDelta: input.quantityDelta,
          unitCostMinor,
          totalCostImpactMinor: input.quantityDelta < 0 ? totalCostImpactMinor : 0,
          reason: input.reason,
          affectedBatches,
          performedBy: user._id,
        },
      ],
      { session },
    );

    if (input.quantityDelta > 0) {
      await StockMovementModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: input.branchId,
            medicineId: med._id,
            batchId: targetBatch?._id,
            type: StockMovementTypeEnum.ADJUSTMENT_IN,
            quantityDelta: input.quantityDelta,
            unitCostMinor,
            totalCostMinor: input.quantityDelta * unitCostMinor,
            balanceBefore,
            balanceAfter,
            referenceType: "stock_adjustment",
            referenceId: adj._id,
            reason: input.reason,
            performedBy: user._id,
          },
        ],
        { session },
      );
    } else {
      let runningBalance = balanceBefore;
      const movements = affectedBatches.map((ab) => {
        const after = Math.max(0, runningBalance - ab.quantity);
        const doc = {
          ownerId: user.ownerId,
          branchId: input.branchId,
          medicineId: med._id,
          batchId: ab.batchId,
          type: StockMovementTypeEnum.ADJUSTMENT_OUT,
          quantityDelta: -ab.quantity,
          unitCostMinor: ab.unitCostMinor,
          totalCostMinor: -ab.totalCostMinor,
          balanceBefore: runningBalance,
          balanceAfter: after,
          referenceType: "stock_adjustment",
          referenceId: adj._id,
          reason: input.reason,
          performedBy: user._id,
        };
        runningBalance = after;
        return doc;
      });
      if (movements.length) {
        await StockMovementModel.create(movements, { session, ordered: true });
      }
    }

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: input.branchId,
      action: ActivityActionEnum.STOCK_ADJUSTED,
      entityType: "stock_adjustment",
      entityId: adj._id,
      oldValues: { availableQuantity: balanceBefore },
      newValues: {
        availableQuantity: balanceAfter,
        adjustmentType: input.adjustmentType,
        quantityDelta: input.quantityDelta,
        affectedBatches,
      },
      reason: input.reason,
      ip,
      session,
    });

    return adj.toObject();
  });

  await scheduleForecastRecalculation({
    ownerId: user.ownerId,
    pairs: [{ branchId: input.branchId, medicineId: med._id }],
  });

  return result;
};

/**
 * Controlled Stock Removal From a Branch (Module 1):
 * - Supports pack/strip unit conversion, FEFO or explicit batch selection, and expired-batch write-offs
 * - Atomic conditional batch deduction preventing negative stock under concurrent load
 * - Immutable per-batch movement ledger + StockAdjustment + audit trail (never deletes medicine or history)
 */
export const removeStockFromBranch = async (input, user, ip) => {
  await assertBranchAccess(user, input.branchId, { requireActive: true });

  if (input.idempotencyKey) {
    const existing = await StockAdjustmentModel.findOne({
      ownerId: user.ownerId,
      idempotencyKey: input.idempotencyKey,
    })
      .populate("branchId", "name")
      .populate("medicineId", "brandName brandNameAr genericName barcode isStripBased stripsPerPack")
      .lean();
    if (existing) {
      return {
        adjustment: existing,
        affectedBatches: existing.affectedBatches ?? [],
        baseQuantityRemoved: Math.abs(existing.quantityDelta),
        unitType: existing.unitType ?? "base",
        inputQuantity: existing.inputQuantity ?? Math.abs(existing.quantityDelta),
        idempotentReplay: true,
      };
    }
  }

  const med = await MedicineModel.findOne({
    _id: input.medicineId,
    $or: [
      { scope: "global", ownerId: null },
      { scope: "tenant", ownerId: user.ownerId },
    ],
  }).lean();
  if (!med) throw NotFoundException({ message: "Medicine not found" });

  const { baseQuantity, resolvedUnitType, stripsPerPack } =
    resolveRemovalBaseUnits({
      quantity: input.quantity,
      unitType: input.unitType,
      isStripBased: Boolean(med.isStripBased),
      stripsPerPack: med.stripsPerPack ?? 1,
    });

  const adjustmentType = mapRemovalReasonToAdjustmentType(input.reasonCategory);
  const fullReason = buildRemovalReasonText({
    reasonCategory: input.reasonCategory,
    reason: input.reason,
    notes: input.notes,
  });

  const settings = await getTenantSettings(user.ownerId);

  const outcome = await runInTransaction(async (session) => {
    const stock = await PharmacyStockModel.findOne({
      ownerId: user.ownerId,
      branchId: input.branchId,
      medicineId: med._id,
    }).session(session);
    const balanceBefore = stock?.availableQuantity ?? 0;

    const todayStart = startOfTodayUtc(settings.timezone);
    const candidateBatches = await StockBatchModel.find({
      ownerId: user.ownerId,
      branchId: input.branchId,
      medicineId: med._id,
      remainingQuantity: { $gt: 0 },
      ...(input.batchId ? { _id: input.batchId } : {}),
    })
      .sort({ expiryDate: 1, createdAt: 1, _id: 1 })
      .session(session)
      .lean();

    const { plan, canFulfill, totalPlanned } = planBatchDeductions({
      batches: candidateBatches,
      removeQty: baseQuantity,
      reasonCategory: input.reasonCategory,
      todayStart,
      explicitBatchId: input.batchId ?? null,
    });

    if (!canFulfill) {
      throw BadRequestException({
        message: input.batchId
          ? `Insufficient remaining stock in selected batch (requested ${baseQuantity}, available ${totalPlanned})`
          : `Insufficient available stock in branch (requested ${baseQuantity}, available ${totalPlanned})`,
      });
    }

    const affectedBatches = [];
    let totalCostImpactMinor = 0;

    for (const step of plan) {
      const nextStatus =
        step.remainingAfter === 0
          ? input.reasonCategory === "expired" || step.isExpiredBatch
            ? BatchStatusEnum.EXPIRED
            : BatchStatusEnum.DEPLETED
          : undefined;
      const updated = await StockBatchModel.findOneAndUpdate(
        {
          _id: step.batchId,
          ownerId: user.ownerId,
          branchId: input.branchId,
          medicineId: med._id,
          remainingQuantity: { $gte: step.quantity },
        },
        {
          $inc: { remainingQuantity: -step.quantity },
          ...(nextStatus ? { $set: { status: nextStatus } } : {}),
        },
        { new: true, session },
      );
      if (!updated) {
        throw BadRequestException({
          message:
            "Concurrent stock removal detected. Available quantity changed, please retry.",
        });
      }
      affectedBatches.push({
        batchId: updated._id,
        batchNumber: updated.batchNumber,
        expiryDate: updated.expiryDate,
        quantity: step.quantity,
        unitCostMinor: step.unitCostMinor,
        totalCostMinor: step.totalCostMinor,
        isExpiredBatch: step.isExpiredBatch,
      });
      totalCostImpactMinor += step.totalCostMinor;
    }

    const updatedStock = await refreshStockSummary({
      session,
      ownerId: user.ownerId,
      branchId: toObjectId(input.branchId),
      medicineId: med._id,
      timezone: settings.timezone,
    });
    const balanceAfter = updatedStock?.availableQuantity ?? 0;

    const avgUnitCostMinor =
      baseQuantity > 0 ? Math.round(totalCostImpactMinor / baseQuantity) : 0;

    const [adj] = await StockAdjustmentModel.create(
      [
        {
          ownerId: user.ownerId,
          branchId: input.branchId,
          medicineId: med._id,
          batchId: affectedBatches[0]?.batchId,
          adjustmentType,
          reasonCategory: input.reasonCategory,
          notes: input.notes?.trim() || undefined,
          unitType: resolvedUnitType,
          inputQuantity: input.quantity,
          quantityDelta: -baseQuantity,
          unitCostMinor: avgUnitCostMinor,
          totalCostImpactMinor,
          reason: fullReason,
          affectedBatches: affectedBatches.map(
            ({ isExpiredBatch: _ignored, ...rest }) => rest,
          ),
          ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
          performedBy: user._id,
        },
      ],
      { session },
    );

    let runningBalance = balanceBefore;
    const movements = affectedBatches.map((ab) => {
      const deductFromActive = ab.isExpiredBatch ? 0 : ab.quantity;
      const after = Math.max(0, runningBalance - deductFromActive);
      const doc = {
        ownerId: user.ownerId,
        branchId: input.branchId,
        medicineId: med._id,
        batchId: ab.batchId,
        type: StockMovementTypeEnum.ADJUSTMENT_OUT,
        quantityDelta: -ab.quantity,
        unitCostMinor: ab.unitCostMinor,
        totalCostMinor: -ab.totalCostMinor,
        balanceBefore: runningBalance,
        balanceAfter: after,
        referenceType: "stock_adjustment",
        referenceId: adj._id,
        reason: fullReason,
        performedBy: user._id,
      };
      runningBalance = after;
      return doc;
    });
    if (movements.length) {
      await StockMovementModel.create(movements, { session, ordered: true });
    }

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: input.branchId,
      action: ActivityActionEnum.STOCK_REMOVED,
      entityType: "stock_adjustment",
      entityId: adj._id,
      oldValues: { availableQuantity: balanceBefore },
      newValues: {
        availableQuantity: balanceAfter,
        medicineId: String(med._id),
        medicineName: med.brandName,
        reasonCategory: input.reasonCategory,
        adjustmentType,
        inputQuantity: input.quantity,
        unitType: resolvedUnitType,
        stripsPerPack,
        baseQuantityRemoved: baseQuantity,
        totalCostImpactMinor,
        affectedBatches: affectedBatches.map((ab) => ({
          batchId: String(ab.batchId),
          batchNumber: ab.batchNumber,
          quantity: ab.quantity,
        })),
      },
      reason: fullReason,
      ip,
      session,
    });

    return {
      adjustment: adj.toObject(),
      affectedBatches,
      balanceBefore,
      balanceAfter,
      baseQuantityRemoved: baseQuantity,
      unitType: resolvedUnitType,
      inputQuantity: input.quantity,
      totalCostImpactMinor,
    };
  });

  await scheduleForecastRecalculation({
    ownerId: user.ownerId,
    pairs: [{ branchId: input.branchId, medicineId: med._id }],
  });

  return outcome;
};

export const listStockAdjustments = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "adjustmentType", "quantityDelta"],
    defaultSort: "createdAt:desc",
  });
  const filter = { ownerId: user.ownerId };
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) filter.branchId = branchScope;
  if (query.medicineId) filter.medicineId = toObjectId(query.medicineId);
  if (query.adjustmentType) filter.adjustmentType = query.adjustmentType;
  if (query.from || query.to) {
    filter.createdAt = {};
    if (query.from) filter.createdAt.$gte = combineDateTime(query.from);
    if (query.to) filter.createdAt.$lte = combineDateTime(query.to, "23:59");
  }

  const [rows, total] = await Promise.all([
    StockAdjustmentModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate(
        "medicineId",
        "brandName brandNameAr genericName barcode isStripBased stripsPerPack",
      )
      .populate("performedBy", "fullName")
      .lean(),
    StockAdjustmentModel.countDocuments(filter),
  ]);

  const data = rows.map((r) => {
    if (isBranchScopedRole(user.role)) {
      const { unitCostMinor: _u, totalCostImpactMinor: _t, ...safe } = r;
      return {
        ...safe,
        affectedBatches: (r.affectedBatches ?? []).map(
          ({ unitCostMinor: _bu, totalCostMinor: _bt, ...b }) => b,
        ),
      };
    }
    return r;
  });

  return { count: data.length, data, meta: buildMeta({ ...p, total }) };
};

/**
 * Owner-only Stock Reset (BR-07, Section 7.5):
 * Requires confirmText === "RESET INVENTORY" + Owner password verification.
 * Preserves all historical batches & movements via auditable zeroing.
 */
export const resetInventory = async (input, user, ip) => {
  const ownerDoc = await UserModel.findById(user._id)
    .select("+passwordHash")
    .lean();
  if (!ownerDoc || !(await compare(input.password, ownerDoc.passwordHash))) {
    throw UnauthorizedException({ message: "Password verification failed" });
  }

  if (input.scope === "branch") {
    await assertBranchAccess(user, input.branchId, { requireActive: false });
  }

  const filter = { ownerId: user.ownerId, availableQuantity: { $gt: 0 } };
  if (input.scope === "branch") filter.branchId = toObjectId(input.branchId);
  if (input.scope === "medicines") {
    filter.medicineId = { $in: input.medicineIds.map(toObjectId) };
    if (input.branchId) {
      await assertBranchAccess(user, input.branchId, { requireActive: false });
      filter.branchId = toObjectId(input.branchId);
    }
  }

  const summary = await runInTransaction(async (session) => {
    const stocks = await PharmacyStockModel.find(filter).session(session);
    let totalUnitsReset = 0;
    let totalValueResetMinor = 0;

    for (const st of stocks) {
      const qtyBefore = st.availableQuantity;
      const costImpact = qtyBefore * st.weightedAvgCostMinor;
      totalUnitsReset += qtyBefore;
      totalValueResetMinor += costImpact;

      await StockBatchModel.updateMany(
        {
          ownerId: user.ownerId,
          branchId: st.branchId,
          medicineId: st.medicineId,
          remainingQuantity: { $gt: 0 },
        },
        { $set: { remainingQuantity: 0, status: BatchStatusEnum.RESET } },
        { session },
      );

      st.availableQuantity = 0;
      st.weightedAvgCostMinor = 0;
      st.nearestExpiryDate = null;
      st.stockStatus = "out_of_stock";
      await st.save({ session });

      const [adj] = await StockAdjustmentModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: st.branchId,
            medicineId: st.medicineId,
            adjustmentType: StockAdjustmentTypeEnum.STOCK_RESET,
            quantityDelta: -qtyBefore,
            unitCostMinor:
              qtyBefore > 0 ? Math.round(costImpact / qtyBefore) : 0,
            totalCostImpactMinor: costImpact,
            reason: input.reason,
            performedBy: user._id,
          },
        ],
        { session },
      );

      await StockMovementModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: st.branchId,
            medicineId: st.medicineId,
            type: StockMovementTypeEnum.STOCK_RESET,
            quantityDelta: -qtyBefore,
            unitCostMinor:
              qtyBefore > 0 ? Math.round(costImpact / qtyBefore) : 0,
            totalCostMinor: -costImpact,
            balanceBefore: qtyBefore,
            balanceAfter: 0,
            referenceType: "stock_adjustment",
            referenceId: adj._id,
            reason: input.reason,
            performedBy: user._id,
          },
        ],
        { session },
      );
    }

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: input.branchId ?? null,
      action: ActivityActionEnum.STOCK_RESET,
      entityType: "inventory",
      oldValues: {
        affectedSkus: stocks.length,
        totalUnitsReset,
        totalValueResetMinor,
      },
      newValues: { scope: input.scope, remainingUnits: 0 },
      reason: input.reason,
      ip,
      session,
    });

    return {
      affectedSkus: stocks.length,
      totalUnitsReset,
      totalValueResetMinor,
    };
  });

  await notifyOwner({
    ownerId: user.ownerId,
    branchId: input.branchId ?? null,
    type: NotificationTypeEnum.SYSTEM,
    title: "Inventory Reset Completed",
    titleAr: "تم تصفير المخزون",
    message: `Stock reset (${input.scope}) cleared ${summary.totalUnitsReset} units across ${summary.affectedSkus} items.`,
    messageAr: `تم تصفير ${summary.totalUnitsReset} وحدة في ${summary.affectedSkus} صنف.`,
    severity: "warning",
  });

  recalculateForecastsForOwner(user.ownerId, {
    branchId: input.branchId ?? null,
  }).catch((e) =>
    console.error("Forecast recalculation after stock reset failed:", e.message),
  );

  return summary;
};

export const getLowStockAlerts = async (query, user) => {
  const forecastingEnabled = await isInventoryForecastingEnabledForOwner(
    user.ownerId,
  );
  if (!forecastingEnabled) {
    const filter = {
      ownerId: user.ownerId,
      stockStatus: { $in: ["low_stock", "out_of_stock"] },
    };
    const branchScope = allowedBranchFilter(user, query.branchId);
    if (branchScope) filter.branchId = branchScope;

    const rows = await PharmacyStockModel.find(filter)
      .sort({ availableQuantity: 1 })
      .limit(200)
      .populate("branchId", "name")
      .populate(
        "medicineId",
        "brandName brandNameAr genericName barcode dosageForm concentration isStripBased stripsPerPack packagingType",
      )
      .lean();
    return rows.map((r) => serializeStockRow(r, user.role));
  }

  const result = await listForecasts(
    {
      branchId: query.branchId,
      alertsOnly: "true",
      limit: "200",
      sortBy: "urgency",
    },
    user,
  );
  // Maintain backward-compatible StockRow shape while backed by StockForecastModel (single source of truth)
  return result.data.map((f) => ({
    ...f,
    availableQuantity: f.availableSellableStock,
    stockStatus:
      f.alertLevel === "out_of_stock" ? "out_of_stock" : "low_stock",
  }));
};

export const getExpiryAlerts = async (query, user) => {
  const settings = await getTenantSettings(user.ownerId);
  const days = query.days ?? Math.max(...(settings.expiryAlertDays ?? [90]));
  const todayStart = startOfTodayUtc(settings.timezone);
  const horizon = new Date(todayStart.getTime() + days * 86_400_000);

  const filter = {
    ownerId: user.ownerId,
    remainingQuantity: { $gt: 0 },
    status: { $in: [BatchStatusEnum.ACTIVE, BatchStatusEnum.EXPIRED] },
    expiryDate: { $lte: horizon },
  };
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) {
    filter.branchId =
      typeof branchScope === "object" && Array.isArray(branchScope.$in)
        ? { $in: branchScope.$in.map((id) => toObjectId(id)) }
        : toObjectId(branchScope);
  }

  const maxLimit = Math.min(Math.max(Number(query.limit) || 500, 1), 1000);
  const batches = await StockBatchModel.find(filter)
    .sort({ expiryDate: 1 })
    .limit(maxLimit)
    .populate("branchId", "name")
    .populate("medicineId", "brandName genericName barcode")
    .populate("supplierId", "name")
    .lean();

  const buckets = { expired: [], within30Days: [], within60Days: [], within90Days: [], later: [] };
  for (const b of batches) {
    const row = serializeBatchRow(b, user.role);
    const daysLeft = Math.floor(
      (new Date(b.expiryDate).getTime() - todayStart.getTime()) / 86_400_000,
    );
    row.daysUntilExpiry = daysLeft;
    if (daysLeft <= 0) buckets.expired.push(row);
    else if (daysLeft <= 30) buckets.within30Days.push(row);
    else if (daysLeft <= 60) buckets.within60Days.push(row);
    else if (daysLeft <= 90) buckets.within90Days.push(row);
    else buckets.later.push(row);
  }

  return {
    horizonDays: days,
    counts: {
      expired: buckets.expired.length,
      within30Days: buckets.within30Days.length,
      within60Days: buckets.within60Days.length,
      within90Days: buckets.within90Days.length,
    },
    buckets,
  };
};

export const getDeadStockReport = async (query, user) => {
  const settings = await getTenantSettings(user.ownerId);
  const days = query.days ?? settings.slowStockDays ?? 60;
  const cutoff = new Date(Date.now() - days * 86_400_000);
  const p = parsePagination(query, {
    sortable: ["availableQuantity", "lastSoldAt", "createdAt"],
    defaultSort: "availableQuantity:desc",
    maxLimit: 200,
  });

  const filter = {
    ownerId: user.ownerId,
    availableQuantity: { $gt: 0 },
    $or: [
      { lastSoldAt: { $lte: cutoff } },
      { lastSoldAt: null, createdAt: { $lte: cutoff } },
    ],
  };
  if (query.branchId) filter.branchId = toObjectId(query.branchId);

  const [rows, total] = await Promise.all([
    PharmacyStockModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate(
        "medicineId",
        "brandName genericName barcode unitOfMeasurement isStripBased stripsPerPack packagingType",
      )
      .lean(),
    PharmacyStockModel.countDocuments(filter),
  ]);

  const nowMs = Date.now();
  const data = rows.map((r) => {
    const refDate = r.lastSoldAt ?? r.createdAt;
    const daysWithoutSales = Math.floor(
      (nowMs - new Date(refDate).getTime()) / 86_400_000,
    );
    return {
      ...serializeStockRow(r, RoleEnum.OWNER),
      daysWithoutSales,
      frozenCapitalMinor: r.availableQuantity * r.weightedAvgCostMinor,
    };
  });

  const totalFrozenCapitalMinor = data.reduce(
    (acc, d) => acc + d.frozenCapitalMinor,
    0,
  );

  return {
    thresholdDays: days,
    totalFrozenCapitalMinor,
    count: data.length,
    data,
    meta: buildMeta({ ...p, total }),
  };
};
