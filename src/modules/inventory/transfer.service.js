import {
  ActivityActionEnum,
  BatchStatusEnum,
  BranchStatusEnum,
  RoleEnum,
  StockMovementTypeEnum,
  TransferStatusEnum,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { runInTransaction } from "../../common/services/db.transaction.js";
import {
  resolveLowStockAlert,
  upsertLowStockAlert,
} from "../../common/services/notification.service.js";
import { buildMeta, parsePagination } from "../../common/utils/index.js";
import {
  MedicineModel,
  nextSequence,
  PharmacyModel,
  PharmacyStockModel,
  StockBatchModel,
  StockMovementModel,
  StockTransferModel,
} from "../../DB/models/index.js";
import {
  computeStockStatus,
  computeWeightedAverageCost,
} from "../accounting/costing.calc.js";
import {
  allocateFefoBatches,
  refreshStockSummary,
} from "../accounting/fefo.service.js";
import { scheduleForecastRecalculation } from "./forecasting.service.js";
import { getTenantSettings } from "../settings/settings.service.js";

const assertTransferApprover = (user) => {
  if (user.role === RoleEnum.OWNER) return;
  if (
    user.permissions?.canApproveTransfers ||
    user.permissions?.canManageTransfers
  ) {
    return;
  }
  throw ForbiddenException({
    message: "Missing permission to approve or manage branch transfers",
  });
};

export const listTransfers = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "status"],
    defaultSort: "createdAt:desc",
  });
  const filter = { ownerId: user.ownerId };
  if (query.status) filter.status = query.status;
  if (query.branchId) {
    filter.$or = [
      { sourceBranchId: query.branchId },
      { destinationBranchId: query.branchId },
    ];
  } else if (user.role === RoleEnum.STAFF) {
    filter.$or = [
      { sourceBranchId: { $in: user.assignedBranchIds ?? [] } },
      { destinationBranchId: { $in: user.assignedBranchIds ?? [] } },
    ];
  }

  const [rows, total] = await Promise.all([
    StockTransferModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("sourceBranchId", "name")
      .populate("destinationBranchId", "name")
      .populate("requestedBy", "fullName")
      .populate("approvedBy", "fullName")
      .populate("completedBy", "fullName")
      .lean(),
    StockTransferModel.countDocuments(filter),
  ]);

  return { count: rows.length, data: rows, meta: buildMeta({ ...p, total }) };
};

export const requestTransfer = async (input, user, ip) => {
  if (input.idempotencyKey) {
    const existing = await StockTransferModel.findOne({
      ownerId: user.ownerId,
      idempotencyKey: input.idempotencyKey,
    }).lean();
    if (existing) return existing;
  }

  const [srcBranch, dstBranch] = await Promise.all([
    PharmacyModel.findOne({
      _id: input.sourceBranchId,
      ownerId: user.ownerId,
      status: BranchStatusEnum.ACTIVE,
    }).lean(),
    PharmacyModel.findOne({
      _id: input.destinationBranchId,
      ownerId: user.ownerId,
      status: BranchStatusEnum.ACTIVE,
    }).lean(),
  ]);
  if (!srcBranch)
    throw NotFoundException({ message: "Active source branch not found" });
  if (!dstBranch)
    throw NotFoundException({ message: "Active destination branch not found" });

  // Validate medicines & check source stock availability
  const medIds = [...new Set(input.items.map((i) => i.medicineId))];
  const [meds, sourceStocks] = await Promise.all([
    MedicineModel.find({
      _id: { $in: medIds },
      $or: [
        { scope: "global", ownerId: null },
        { scope: "tenant", ownerId: user.ownerId },
      ],
    }).lean(),
    PharmacyStockModel.find({
      ownerId: user.ownerId,
      branchId: srcBranch._id,
      medicineId: { $in: medIds },
    }).lean(),
  ]);
  const medMap = new Map(meds.map((m) => [String(m._id), m]));
  const stockMap = new Map(sourceStocks.map((s) => [String(s.medicineId), s]));

  const transferItems = input.items.map((item) => {
    const med = medMap.get(String(item.medicineId));
    if (!med)
      throw NotFoundException({
        message: `Medicine ${item.medicineId} not found`,
      });
    const st = stockMap.get(String(item.medicineId));
    const avail = st?.availableQuantity ?? 0;
    if (avail < item.quantity) {
      throw BadRequestException({
        message: `Insufficient stock for ${med.brandName} in ${srcBranch.name} (available: ${avail}, requested: ${item.quantity})`,
      });
    }
    return {
      medicineId: med._id,
      medicineNameSnapshot: med.brandName,
      quantity: item.quantity,
      batchAllocations: [],
    };
  });

  const seq = await nextSequence(`transfer:${user.ownerId}`);
  const year = new Date().getUTCFullYear();
  const transferNumber = `TRF-${year}-${String(seq).padStart(6, "0")}`;

  const transfer = await StockTransferModel.create({
    ownerId: user.ownerId,
    transferNumber,
    sourceBranchId: srcBranch._id,
    destinationBranchId: dstBranch._id,
    items: transferItems,
    status: TransferStatusEnum.REQUESTED,
    reason: input.reason ?? null,
    requestedBy: user._id,
    idempotencyKey: input.idempotencyKey ?? null,
  });

  await logActivity({
    ownerId: user.ownerId,
    branchId: srcBranch._id,
    userId: user._id,
    action: ActivityActionEnum.TRANSFER_REQUESTED,
    entityType: "StockTransfer",
    entityId: transfer._id,
    reason: input.reason,
    metadata: {
      transferNumber,
      sourceBranch: srcBranch.name,
      destinationBranch: dstBranch.name,
      itemCount: transferItems.length,
    },
    ipAddress: ip,
  });

  return transfer.toObject();
};

export const approveTransfer = async (id, user, ip) => {
  assertTransferApprover(user);
  const transfer = await StockTransferModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!transfer)
    throw NotFoundException({ message: "Stock transfer not found" });
  if (transfer.status !== TransferStatusEnum.REQUESTED) {
    throw BadRequestException({
      message: `Cannot approve transfer in status '${transfer.status}'`,
    });
  }

  transfer.status = TransferStatusEnum.APPROVED;
  transfer.approvedBy = user._id;
  transfer.approvedAt = new Date();
  await transfer.save();

  await logActivity({
    ownerId: user.ownerId,
    branchId: transfer.sourceBranchId,
    userId: user._id,
    action: ActivityActionEnum.TRANSFER_APPROVED,
    entityType: "StockTransfer",
    entityId: transfer._id,
    metadata: { transferNumber: transfer.transferNumber },
    ipAddress: ip,
  });

  // Approved incoming transfers count as confirmed incoming stock on destination branch
  await scheduleForecastRecalculation({
    ownerId: user.ownerId,
    pairs: transfer.items.map((it) => ({
      branchId: transfer.destinationBranchId,
      medicineId: it.medicineId,
    })),
  });

  return transfer.toObject();
};

export const completeTransfer = async (id, user, ip) => {
  assertTransferApprover(user);
  const settings = await getTenantSettings(user.ownerId);
  const lowStockEvents = [];
  const replenishedEvents = [];

  const completed = await runInTransaction(async (session) => {
    const transfer = await StockTransferModel.findOne({
      _id: id,
      ownerId: user.ownerId,
    }).session(session);
    if (!transfer)
      throw NotFoundException({ message: "Stock transfer not found" });
    if (
      transfer.status !== TransferStatusEnum.APPROVED &&
      transfer.status !== TransferStatusEnum.REQUESTED
    ) {
      throw BadRequestException({
        message: `Cannot complete transfer in status '${transfer.status}'`,
      });
    }

    for (const item of transfer.items) {
      const srcStock = await PharmacyStockModel.findOne({
        ownerId: user.ownerId,
        branchId: transfer.sourceBranchId,
        medicineId: item.medicineId,
      }).session(session);
      const srcBefore = srcStock?.availableQuantity ?? 0;

      // 1. Allocate FEFO non-expired batches from source branch
      const allocations = await allocateFefoBatches({
        session,
        ownerId: user.ownerId,
        branchId: transfer.sourceBranchId,
        medicineId: item.medicineId,
        medicineName: item.medicineNameSnapshot,
        requestedQty: item.quantity,
        timezone: settings.timezone,
      });
      item.batchAllocations = allocations;

      const refreshedSrc = await refreshStockSummary({
        session,
        ownerId: user.ownerId,
        branchId: transfer.sourceBranchId,
        medicineId: item.medicineId,
        timezone: settings.timezone,
      });
      if (
        refreshedSrc &&
        refreshedSrc.availableQuantity <= refreshedSrc.minStockThreshold
      ) {
        lowStockEvents.push({
          branchId: transfer.sourceBranchId,
          medicineId: item.medicineId,
          brandName: item.medicineNameSnapshot,
          availableQuantity: refreshedSrc.availableQuantity,
          threshold: refreshedSrc.minStockThreshold,
          suggestedReorderQty: refreshedSrc.suggestedReorderQty ?? 0,
        });
      }

      const srcAfter = Math.max(0, srcBefore - item.quantity);
      const totalTransferCostMinor = allocations.reduce(
        (acc, a) => acc + a.quantity * (a.unitCostMinor ?? 0),
        0,
      );
      const avgUnitCostMinor =
        item.quantity > 0
          ? Math.round(totalTransferCostMinor / item.quantity)
          : 0;

      // 2. Log TRANSFER_OUT movement on source branch
      await StockMovementModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: transfer.sourceBranchId,
            medicineId: item.medicineId,
            batchId: allocations[0]?.batchId ?? null,
            type: StockMovementTypeEnum.TRANSFER_OUT,
            quantityDelta: -item.quantity,
            balanceBefore: srcBefore,
            balanceAfter: srcAfter,
            unitCostMinor: avgUnitCostMinor,
            referenceType: "StockTransfer",
            referenceId: transfer._id,
            reason: `Transfer ${transfer.transferNumber} out`,
            performedBy: user._id,
          },
        ],
        { session },
      );

      // 3. Create destination batches preserving original batchNumber, expiryDate, and unitCostMinor
      let dstStock = await PharmacyStockModel.findOne({
        ownerId: user.ownerId,
        branchId: transfer.destinationBranchId,
        medicineId: item.medicineId,
      }).session(session);
      const dstBefore = dstStock?.availableQuantity ?? 0;

      let firstDstBatchId = null;
      for (const alloc of allocations) {
        const [dstBatch] = await StockBatchModel.create(
          [
            {
              ownerId: user.ownerId,
              branchId: transfer.destinationBranchId,
              medicineId: item.medicineId,
              batchNumber: alloc.batchNumber,
              unitPurchasePriceMinor: alloc.unitCostMinor ?? 0,
              effectiveUnitCostMinor: alloc.unitCostMinor ?? 0,
              originalQuantity: alloc.quantity,
              bonusQuantity: 0,
              remainingQuantity: alloc.quantity,
              expiryDate: alloc.expiryDate,
              status: BatchStatusEnum.ACTIVE,
              createdBy: user._id,
            },
          ],
          { session },
        );
        if (!firstDstBatchId) firstDstBatchId = dstBatch._id;
      }

      const newDstWac = computeWeightedAverageCost({
        existingQty: dstBefore,
        existingAvgCostMinor: dstStock?.weightedAvgCostMinor ?? 0,
        incomingQty: item.quantity,
        incomingTotalCostMinor: totalTransferCostMinor,
      });

      if (!dstStock) {
        const med = await MedicineModel.findById(item.medicineId)
          .select("defaultSellingPriceMinor")
          .lean();
        const threshold = settings.defaultMinStockThreshold ?? 10;
        [dstStock] = await PharmacyStockModel.create(
          [
            {
              ownerId: user.ownerId,
              branchId: transfer.destinationBranchId,
              medicineId: item.medicineId,
              availableQuantity: item.quantity,
              weightedAvgCostMinor: newDstWac,
              sellingPriceMinor:
                srcStock?.sellingPriceMinor ?? med?.defaultSellingPriceMinor ?? 0,
              minStockThreshold: threshold,
              stockStatus: computeStockStatus(item.quantity, threshold),
            },
          ],
          { session },
        );
      } else {
        dstStock.weightedAvgCostMinor = newDstWac;
        if (
          (!dstStock.sellingPriceMinor || dstStock.sellingPriceMinor === 0) &&
          srcStock?.sellingPriceMinor > 0
        ) {
          dstStock.sellingPriceMinor = srcStock.sellingPriceMinor;
        }
        await dstStock.save({ session });
      }

      const refreshedDst = await refreshStockSummary({
        session,
        ownerId: user.ownerId,
        branchId: transfer.destinationBranchId,
        medicineId: item.medicineId,
        timezone: settings.timezone,
      });
      if (
        refreshedDst &&
        refreshedDst.availableQuantity > refreshedDst.minStockThreshold
      ) {
        replenishedEvents.push({
          branchId: transfer.destinationBranchId,
          medicineId: item.medicineId,
        });
      }

      // 4. Log TRANSFER_IN movement on destination branch
      await StockMovementModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: transfer.destinationBranchId,
            medicineId: item.medicineId,
            batchId: firstDstBatchId,
            type: StockMovementTypeEnum.TRANSFER_IN,
            quantityDelta: item.quantity,
            balanceBefore: dstBefore,
            balanceAfter: dstBefore + item.quantity,
            unitCostMinor: avgUnitCostMinor,
            referenceType: "StockTransfer",
            referenceId: transfer._id,
            reason: `Transfer ${transfer.transferNumber} in`,
            performedBy: user._id,
          },
        ],
        { session },
      );
    }

    if (!transfer.approvedBy) {
      transfer.approvedBy = user._id;
      transfer.approvedAt = new Date();
    }
    transfer.status = TransferStatusEnum.COMPLETED;
    transfer.completedBy = user._id;
    transfer.completedAt = new Date();
    await transfer.save({ session });
    return transfer.toObject();
  });

  await logActivity({
    ownerId: user.ownerId,
    branchId: completed.destinationBranchId,
    userId: user._id,
    action: ActivityActionEnum.TRANSFER_COMPLETED,
    entityType: "StockTransfer",
    entityId: completed._id,
    metadata: { transferNumber: completed.transferNumber },
    ipAddress: ip,
  });

  // Recalculate predictive forecasts for BOTH source & destination branches (non-blocking)
  const affectedPairs = [];
  for (const it of completed.items ?? []) {
    affectedPairs.push(
      { branchId: completed.sourceBranchId, medicineId: it.medicineId },
      { branchId: completed.destinationBranchId, medicineId: it.medicineId },
    );
  }
  await scheduleForecastRecalculation({
    ownerId: user.ownerId,
    pairs: affectedPairs,
  });

  return completed;
};

export const rejectTransfer = async (id, input, user, ip) => {
  assertTransferApprover(user);
  const transfer = await StockTransferModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!transfer)
    throw NotFoundException({ message: "Stock transfer not found" });
  const wasApproved = transfer.status === TransferStatusEnum.APPROVED;
  if (
    transfer.status !== TransferStatusEnum.REQUESTED &&
    transfer.status !== TransferStatusEnum.APPROVED
  ) {
    throw BadRequestException({
      message: `Cannot reject transfer in status '${transfer.status}'`,
    });
  }

  transfer.status = TransferStatusEnum.REJECTED;
  transfer.rejectedBy = user._id;
  transfer.rejectedAt = new Date();
  transfer.rejectReason = input.reason;
  await transfer.save();

  await logActivity({
    ownerId: user.ownerId,
    branchId: transfer.sourceBranchId,
    userId: user._id,
    action: ActivityActionEnum.TRANSFER_REJECTED,
    entityType: "StockTransfer",
    entityId: transfer._id,
    reason: input.reason,
    metadata: { transferNumber: transfer.transferNumber },
    ipAddress: ip,
  });

  if (wasApproved) {
    await scheduleForecastRecalculation({
      ownerId: user.ownerId,
      pairs: transfer.items.map((it) => ({
        branchId: transfer.destinationBranchId,
        medicineId: it.medicineId,
      })),
    });
  }

  return transfer.toObject();
};
