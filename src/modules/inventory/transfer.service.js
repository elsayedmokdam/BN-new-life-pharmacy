import {
  ActivityActionEnum,
  BatchStatusEnum,
  BranchStatusEnum,
  NotificationTypeEnum,
  RoleEnum,
  StockAdjustmentTypeEnum,
  StockMovementTypeEnum,
  TransferDiscrepancyResolutionEnum,
  TransferStatusEnum,
  UserStatusEnum,
  BRANCH_SCOPED_ROLES,
  isBranchScopedRole,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { runInTransaction } from "../../common/services/db.transaction.js";
import {
  buildMeta,
  escapeRegex,
  parsePagination,
  toObjectId,
} from "../../common/utils/index.js";
import {
  MedicineModel,
  nextSequence,
  NotificationModel,
  PharmacyModel,
  PharmacyStockModel,
  StaffPharmacyModel,
  StockAdjustmentModel,
  StockBatchModel,
  StockMovementModel,
  StockTransferModel,
  UserModel,
} from "../../DB/models/index.js";
import {
  computeStockStatus,
  computeWeightedAverageCost,
} from "../accounting/costing.calc.js";
import {
  allocateFefoBatches,
  refreshStockSummary,
} from "../accounting/fefo.service.js";
import { getTenantSettings } from "../settings/settings.service.js";
import { scheduleForecastRecalculation } from "./forecasting.service.js";
import { resolveRemovalBaseUnits } from "./stockRemoval.helper.js";
import { computeTransferReceiptPlan } from "./transfer.helper.js";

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

const assertTransferRequester = (user) => {
  if (user.role === RoleEnum.OWNER) return;
  if (
    user.permissions?.canRequestTransfers !== false ||
    user.permissions?.canManageTransfers
  ) {
    return;
  }
  throw ForbiddenException({
    message: "Missing permission to request branch transfers",
  });
};

const assertStaffBranchOverlap = (user, branchIds = []) => {
  if (user.role === RoleEnum.OWNER) return;
  const assigned = new Set((user.assignedBranchIds ?? []).map(String));
  const allowed = branchIds.some((b) => assigned.has(String(b)));
  if (!allowed) {
    throw ForbiddenException({
      message: "You do not have access to this branch transfer",
    });
  }
};

const populateTransferQuery = (q) =>
  q
    .populate("sourceBranchId", "name address phone")
    .populate("destinationBranchId", "name address phone")
    .populate("requestedBy", "fullName")
    .populate("approvedBy", "fullName")
    .populate("dispatchedBy", "fullName")
    .populate("receivedBy", "fullName")
    .populate("completedBy", "fullName")
    .populate("rejectedBy", "fullName")
    .populate("cancelledBy", "fullName")
    .populate("discrepancies.reportedBy", "fullName")
    .populate("discrepancies.resolvedBy", "fullName")
    .populate("receiveReceipts.receivedBy", "fullName");

const stripTransferCostForStaff = (doc, role) => {
  if (!isBranchScopedRole(role) || !doc) return doc;
  return {
    ...doc,
    items: (doc.items ?? []).map((it) => ({
      ...it,
      batchAllocations: (it.batchAllocations ?? []).map(
        ({
          unitCostMinor: _u,
          effectiveUnitCostMinor: _e,
          unitPurchasePriceMinor: _p,
          purchaseDiscountPctBps: _d,
          purchaseDiscountRank: _r,
          ...safeAlloc
        }) => safeAlloc,
      ),
    })),
  };
};

/**
 * Deduplicated transfer lifecycle notification helper (never throws).
 * Notifies the Owner + active staff assigned to the target branch with transfer/inventory permissions.
 */
const notifyTransferEvent = async ({
  ownerId,
  branchId,
  transferId,
  eventKey,
  type,
  title,
  titleAr,
  message,
  messageAr,
  severity = "info",
}) => {
  try {
    const oid = toObjectId(ownerId);
    const bid = toObjectId(branchId);
    const recipients = [String(oid)];

    const links = await StaffPharmacyModel.find({
      ownerId: oid,
      branchId: bid,
    })
      .select("staffId")
      .lean();
    if (links.length) {
      const staff = await UserModel.find({
        _id: { $in: links.map((l) => l.staffId) },
        ownerId: oid,
        role: { $in: BRANCH_SCOPED_ROLES },
        status: UserStatusEnum.ACTIVE,
      })
        .select("_id permissions")
        .lean();
      for (const s of staff) {
        if (
          s.permissions?.canManageTransfers ||
          s.permissions?.canApproveTransfers ||
          s.permissions?.canRequestTransfers !== false ||
          s.permissions?.canViewInventory !== false
        ) {
          recipients.push(String(s._id));
        }
      }
    }

    const uniqueRecipients = [...new Set(recipients)];
    for (const uid of uniqueRecipients) {
      const alertKey = `transfer:${String(transferId)}:${eventKey}:${uid}`;
      const existing = await NotificationModel.findOne({
        ownerId: oid,
        userId: toObjectId(uid),
        alertKey,
      }).lean();
      if (existing) continue;
      await NotificationModel.create({
        ownerId: oid,
        userId: toObjectId(uid),
        branchId: bid,
        type,
        title,
        titleAr,
        message,
        messageAr,
        severity,
        alertKey,
        metadata: { transferId: String(transferId), eventKey },
      });
    }
  } catch (err) {
    console.error("Transfer notification error:", err?.message || err);
  }
};

export const listTransfers = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "status", "dispatchedAt", "completedAt"],
    defaultSort: "createdAt:desc",
  });
  const filter = { ownerId: user.ownerId };
  if (query.status) filter.status = query.status;

  if (query.sourceBranchId) {
    assertStaffBranchOverlap(user, [query.sourceBranchId]);
    filter.sourceBranchId = toObjectId(query.sourceBranchId);
  }
  if (query.destinationBranchId) {
    assertStaffBranchOverlap(user, [query.destinationBranchId]);
    filter.destinationBranchId = toObjectId(query.destinationBranchId);
  }

  if (query.branchId) {
    assertStaffBranchOverlap(user, [query.branchId]);
    const bid = toObjectId(query.branchId);
    if (query.direction === "outgoing") {
      filter.sourceBranchId = bid;
    } else if (query.direction === "incoming") {
      filter.destinationBranchId = bid;
    } else {
      filter.$or = [{ sourceBranchId: bid }, { destinationBranchId: bid }];
    }
  } else if (isBranchScopedRole(user.role)) {
    const assigned = (user.assignedBranchIds ?? []).map(toObjectId);
    if (query.direction === "outgoing") {
      filter.sourceBranchId = { $in: assigned };
    } else if (query.direction === "incoming") {
      filter.destinationBranchId = { $in: assigned };
    } else {
      filter.$or = [
        { sourceBranchId: { $in: assigned } },
        { destinationBranchId: { $in: assigned } },
      ];
    }
  }

  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i");
    const searchOr = [
      { transferNumber: rx },
      { referenceCode: rx },
      { "items.medicineNameSnapshot": rx },
    ];
    if (filter.$or) {
      filter.$and = [{ $or: filter.$or }, { $or: searchOr }];
      delete filter.$or;
    } else {
      filter.$or = searchOr;
    }
  }

  const [rows, total] = await Promise.all([
    populateTransferQuery(
      StockTransferModel.find(filter).sort(p.sort).skip(p.skip).limit(p.limit),
    ).lean(),
    StockTransferModel.countDocuments(filter),
  ]);

  return {
    count: rows.length,
    data: rows.map((r) => stripTransferCostForStaff(r, user.role)),
    meta: buildMeta({ ...p, total }),
  };
};

export const getTransferById = async (id, user) => {
  const transfer = await populateTransferQuery(
    StockTransferModel.findOne({ _id: id, ownerId: user.ownerId }),
  ).lean();
  if (!transfer)
    throw NotFoundException({ message: "Stock transfer not found" });
  assertStaffBranchOverlap(user, [
    transfer.sourceBranchId?._id ?? transfer.sourceBranchId,
    transfer.destinationBranchId?._id ?? transfer.destinationBranchId,
  ]);
  return stripTransferCostForStaff(transfer, user.role);
};

export const requestTransfer = async (input, user, ip) => {
  assertTransferRequester(user);
  assertStaffBranchOverlap(user, [
    input.sourceBranchId,
    input.destinationBranchId,
  ]);

  if (input.idempotencyKey) {
    const existing = await populateTransferQuery(
      StockTransferModel.findOne({
        ownerId: user.ownerId,
        idempotencyKey: input.idempotencyKey,
      }),
    ).lean();
    if (existing) return stripTransferCostForStaff(existing, user.role);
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

  // Merge duplicate medicine rows if any, converting pack/strip units into base units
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

  const aggregatedByMed = new Map();
  for (const item of input.items) {
    const med = medMap.get(String(item.medicineId));
    if (!med) {
      throw NotFoundException({
        message: `Medicine ${item.medicineId} not found`,
      });
    }
    const { baseQuantity, resolvedUnitType } = resolveRemovalBaseUnits({
      quantity: item.quantity,
      unitType: item.unitType ?? "base",
      isStripBased: Boolean(med.isStripBased),
      stripsPerPack: med.stripsPerPack ?? 1,
    });
    const key = String(med._id);
    const prev = aggregatedByMed.get(key);
    if (prev) {
      prev.quantity += baseQuantity;
      prev.inputQuantity += item.quantity;
    } else {
      aggregatedByMed.set(key, {
        medicineId: med._id,
        medicineNameSnapshot: med.brandName,
        unitType: resolvedUnitType,
        inputQuantity: item.quantity,
        quantity: baseQuantity,
        dispatchedQuantity: 0,
        receivedQuantity: 0,
        discrepancyQuantity: 0,
        batchAllocations: [],
      });
    }
  }

  const transferItems = [...aggregatedByMed.values()];
  for (const item of transferItems) {
    const st = stockMap.get(String(item.medicineId));
    const avail = st?.availableQuantity ?? 0;
    if (avail < item.quantity) {
      throw BadRequestException({
        message: `Insufficient stock for ${item.medicineNameSnapshot} in ${srcBranch.name} (available: ${avail}, requested: ${item.quantity})`,
      });
    }
  }

  const seq = await nextSequence(`transfer:${user.ownerId}`);
  const year = new Date().getUTCFullYear();
  const transferNumber = `TRF-${year}-${String(seq).padStart(6, "0")}`;
  const initialStatus = input.saveAsDraft
    ? TransferStatusEnum.DRAFT
    : TransferStatusEnum.REQUESTED;

  const transfer = await StockTransferModel.create({
    ownerId: user.ownerId,
    transferNumber,
    referenceCode: input.referenceCode ?? null,
    sourceBranchId: srcBranch._id,
    destinationBranchId: dstBranch._id,
    items: transferItems,
    status: initialStatus,
    reason: input.reason ?? null,
    notes: input.notes ?? null,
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
    newValues: {
      transferNumber,
      referenceCode: transfer.referenceCode,
      status: initialStatus,
      sourceBranch: srcBranch.name,
      destinationBranch: dstBranch.name,
      itemCount: transferItems.length,
    },
    ip,
  });

  if (initialStatus === TransferStatusEnum.REQUESTED) {
    await notifyTransferEvent({
      ownerId: user.ownerId,
      branchId: dstBranch._id,
      transferId: transfer._id,
      eventKey: "requested",
      type: NotificationTypeEnum.TRANSFER_REQUESTED,
      title: `New Stock Transfer ${transferNumber}`,
      titleAr: `طلب تحويل مخزون جديد ${transferNumber}`,
      message: `${transferItems.length} item(s) requested from ${srcBranch.name} to ${dstBranch.name}.`,
      messageAr: `تم طلب تحويل ${transferItems.length} صنف من ${srcBranch.name} إلى ${dstBranch.name}.`,
    });
  }

  return getTransferById(transfer._id, user);
};

export const submitDraftTransfer = async (id, user, ip) => {
  assertTransferRequester(user);
  const transfer = await StockTransferModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!transfer)
    throw NotFoundException({ message: "Stock transfer not found" });
  assertStaffBranchOverlap(user, [
    transfer.sourceBranchId,
    transfer.destinationBranchId,
  ]);
  if (transfer.status !== TransferStatusEnum.DRAFT) {
    throw BadRequestException({
      message: `Only draft transfers can be submitted (current: '${transfer.status}')`,
    });
  }

  transfer.status = TransferStatusEnum.REQUESTED;
  await transfer.save();

  await logActivity({
    ownerId: user.ownerId,
    branchId: transfer.sourceBranchId,
    userId: user._id,
    action: ActivityActionEnum.TRANSFER_REQUESTED,
    entityType: "StockTransfer",
    entityId: transfer._id,
    newValues: {
      transferNumber: transfer.transferNumber,
      status: TransferStatusEnum.REQUESTED,
    },
    ip,
  });

  await notifyTransferEvent({
    ownerId: user.ownerId,
    branchId: transfer.destinationBranchId,
    transferId: transfer._id,
    eventKey: "requested",
    type: NotificationTypeEnum.TRANSFER_REQUESTED,
    title: `New Stock Transfer ${transfer.transferNumber}`,
    titleAr: `طلب تحويل مخزون جديد ${transfer.transferNumber}`,
    message: `Transfer ${transfer.transferNumber} submitted for approval.`,
    messageAr: `تم تقديم التحويل ${transfer.transferNumber} للموافقة.`,
  });

  return getTransferById(transfer._id, user);
};

export const approveTransfer = async (id, user, ip) => {
  assertTransferApprover(user);
  const transfer = await StockTransferModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!transfer)
    throw NotFoundException({ message: "Stock transfer not found" });
  assertStaffBranchOverlap(user, [
    transfer.sourceBranchId,
    transfer.destinationBranchId,
  ]);
  if (
    transfer.status !== TransferStatusEnum.REQUESTED &&
    transfer.status !== TransferStatusEnum.DRAFT
  ) {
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
    newValues: {
      transferNumber: transfer.transferNumber,
      status: TransferStatusEnum.APPROVED,
    },
    ip,
  });

  await scheduleForecastRecalculation({
    ownerId: user.ownerId,
    pairs: transfer.items.map((it) => ({
      branchId: transfer.destinationBranchId,
      medicineId: it.medicineId,
    })),
  });

  return getTransferById(transfer._id, user);
};

/**
 * Step 1 of Physical Stock Movement — DISPATCH (Source -> In Transit):
 * - Atomically deducts source branch batches via FEFO ONCE
 * - Preserves batchNumber, expiryDate, effectiveUnitCostMinor, supplier, purchase invoice, discount rank
 * - Records per-batch TRANSFER_OUT StockMovements with exact cost
 * - Marks transfer as `in_transit`; does NOT add to destination stock yet
 * - Idempotent via `dispatchIdempotencyKey` and atomic status guard
 */
export const dispatchTransfer = async (id, input = {}, user, ip) => {
  assertTransferApprover(user);
  const settings = await getTenantSettings(user.ownerId);

  const dispatched = await runInTransaction(async (session) => {
    const transfer = await StockTransferModel.findOne({
      _id: id,
      ownerId: user.ownerId,
    }).session(session);
    if (!transfer)
      throw NotFoundException({ message: "Stock transfer not found" });
    // Dispatch deducts physical stock from sourceBranchId — staff MUST be assigned to sourceBranchId
    if (isBranchScopedRole(user.role)) {
      const assigned = (user.assignedBranchIds ?? []).map(String);
      if (!assigned.includes(String(transfer.sourceBranchId))) {
        throw ForbiddenException({
          message:
            "You must be assigned to the source branch to dispatch stock from it",
        });
      }
    }

    // Idempotent replay protection
    if (
      transfer.status === TransferStatusEnum.IN_TRANSIT &&
      input?.idempotencyKey &&
      transfer.dispatchIdempotencyKey === input.idempotencyKey
    ) {
      return { transfer: transfer.toObject(), replayed: true };
    }

    if (
      transfer.status !== TransferStatusEnum.APPROVED &&
      transfer.status !== TransferStatusEnum.REQUESTED &&
      transfer.status !== TransferStatusEnum.DRAFT
    ) {
      throw BadRequestException({
        message: `Cannot dispatch transfer in status '${transfer.status}'`,
      });
    }

    // Re-verify both branches are still ACTIVE
    const [srcBranch, dstBranch] = await Promise.all([
      PharmacyModel.findOne({
        _id: transfer.sourceBranchId,
        ownerId: user.ownerId,
        status: BranchStatusEnum.ACTIVE,
      })
        .session(session)
        .lean(),
      PharmacyModel.findOne({
        _id: transfer.destinationBranchId,
        ownerId: user.ownerId,
        status: BranchStatusEnum.ACTIVE,
      })
        .session(session)
        .lean(),
    ]);
    if (!srcBranch || !dstBranch) {
      throw BadRequestException({
        message: "Both source and destination branches must be active to dispatch",
      });
    }

    // Atomic state lock: claim transition to prevent concurrent double-dispatch
    const locked = await StockTransferModel.findOneAndUpdate(
      {
        _id: transfer._id,
        ownerId: user.ownerId,
        status: {
          $in: [
            TransferStatusEnum.DRAFT,
            TransferStatusEnum.REQUESTED,
            TransferStatusEnum.APPROVED,
          ],
        },
      },
      {
        $set: {
          status: TransferStatusEnum.IN_TRANSIT,
          dispatchedBy: user._id,
          dispatchedAt: new Date(),
          ...(input?.idempotencyKey
            ? { dispatchIdempotencyKey: input.idempotencyKey }
            : {}),
        },
      },
      { new: true, session },
    );
    if (!locked) {
      throw BadRequestException({
        message: "Transfer has already been dispatched or modified concurrently",
      });
    }

    for (const item of locked.items) {
      const srcStock = await PharmacyStockModel.findOne({
        ownerId: user.ownerId,
        branchId: locked.sourceBranchId,
        medicineId: item.medicineId,
      }).session(session);
      const srcBefore = srcStock?.availableQuantity ?? 0;

      const allocations = await allocateFefoBatches({
        session,
        ownerId: user.ownerId,
        branchId: locked.sourceBranchId,
        medicineId: item.medicineId,
        medicineName: item.medicineNameSnapshot,
        requestedQty: item.quantity,
        timezone: settings.timezone,
      });

      item.batchAllocations = allocations.map((a) => ({
        batchId: a.batchId,
        batchNumber: a.batchNumber,
        expiryDate: a.expiryDate,
        quantity: a.quantity,
        receivedQuantity: 0,
        unitCostMinor: a.unitCostMinor,
        effectiveUnitCostMinor: a.effectiveUnitCostMinor ?? a.unitCostMinor,
        unitPurchasePriceMinor: a.unitPurchasePriceMinor ?? a.unitCostMinor,
        supplierId: a.supplierId ?? null,
        purchaseInvoiceId: a.purchaseInvoiceId ?? null,
        sellingPriceSnapshotMinor: a.sellingPriceSnapshotMinor ?? null,
        purchaseDiscountPctBps: a.purchaseDiscountPctBps ?? null,
        purchaseDiscountRank: a.purchaseDiscountRank ?? null,
      }));
      item.dispatchedQuantity = item.quantity;
      item.receivedQuantity = 0;
      item.discrepancyQuantity = 0;

      await refreshStockSummary({
        session,
        ownerId: user.ownerId,
        branchId: locked.sourceBranchId,
        medicineId: item.medicineId,
        timezone: settings.timezone,
      });

      // Log per-batch TRANSFER_OUT movements with exact batchId and totalCostMinor
      let runningBalance = srcBefore;
      const outMovements = item.batchAllocations.map((a) => {
        const after = Math.max(0, runningBalance - a.quantity);
        const unitCost = a.effectiveUnitCostMinor ?? a.unitCostMinor ?? 0;
        const doc = {
          ownerId: user.ownerId,
          branchId: locked.sourceBranchId,
          medicineId: item.medicineId,
          batchId: a.batchId,
          type: StockMovementTypeEnum.TRANSFER_OUT,
          quantityDelta: -a.quantity,
          balanceBefore: runningBalance,
          balanceAfter: after,
          unitCostMinor: unitCost,
          totalCostMinor: -(a.quantity * unitCost),
          referenceType: "StockTransfer",
          referenceId: locked._id,
          reason: `Transfer ${locked.transferNumber} dispatched to ${dstBranch.name}`,
          performedBy: user._id,
        };
        runningBalance = after;
        return doc;
      });
      if (outMovements.length) {
        await StockMovementModel.create(outMovements, { session, ordered: true });
      }
    }

    if (!locked.approvedBy) {
      locked.approvedBy = user._id;
      locked.approvedAt = new Date();
    }
    if (input?.notes) {
      locked.notes = locked.notes
        ? `${locked.notes}\nDispatch: ${input.notes}`.slice(0, 1000)
        : input.notes;
    }
    await locked.save({ session });

    await logActivity({
      ownerId: user.ownerId,
      branchId: locked.sourceBranchId,
      userId: user._id,
      action: ActivityActionEnum.TRANSFER_DISPATCHED,
      entityType: "StockTransfer",
      entityId: locked._id,
      newValues: {
        transferNumber: locked.transferNumber,
        status: TransferStatusEnum.IN_TRANSIT,
        sourceBranch: srcBranch.name,
        destinationBranch: dstBranch.name,
      },
      ip,
      session,
    });

    return {
      transfer: locked.toObject(),
      srcBranchName: srcBranch.name,
      dstBranchName: dstBranch.name,
      replayed: false,
    };
  });

  if (!dispatched.replayed) {
    await notifyTransferEvent({
      ownerId: user.ownerId,
      branchId: dispatched.transfer.destinationBranchId,
      transferId: dispatched.transfer._id,
      eventKey: "dispatched",
      type: NotificationTypeEnum.TRANSFER_DISPATCHED,
      title: `Transfer ${dispatched.transfer.transferNumber} In Transit`,
      titleAr: `التحويل ${dispatched.transfer.transferNumber} في الطريق`,
      message: `Dispatched from ${dispatched.srcBranchName} to ${dispatched.dstBranchName}. Ready for receiving.`,
      messageAr: `تم شحن التحويل من ${dispatched.srcBranchName} إلى ${dispatched.dstBranchName} وجاهز للاستلام.`,
    });

    const affectedPairs = [];
    for (const it of dispatched.transfer.items ?? []) {
      affectedPairs.push(
        { branchId: dispatched.transfer.sourceBranchId, medicineId: it.medicineId },
        { branchId: dispatched.transfer.destinationBranchId, medicineId: it.medicineId },
      );
    }
    await scheduleForecastRecalculation({
      ownerId: user.ownerId,
      pairs: affectedPairs,
    });
  }

  return getTransferById(dispatched.transfer._id, user);
};

/**
 * Step 2 of Physical Stock Movement — RECEIVE (In Transit / Partially Received -> Partially Received / Completed):
 * - Supports full or partial receiving + explicit discrepancy reporting (missing/damaged)
 * - Adds ONLY the actually received quantity to destination branch inventory
 * - Preserves original batchNumber, expiryDate, cost, supplier, purchaseInvoice, discount rank + sourceTransferId/sourceBatchId
 * - Records per-batch TRANSFER_IN movements with exact cost; zero artificial revenue/expense/cash entries
 * - Idempotent via `idempotencyKey` recorded in `receiveReceipts[]`
 */
export const receiveTransfer = async (id, input, user, ip) => {
  const settings = await getTenantSettings(user.ownerId);

  const outcome = await runInTransaction(async (session) => {
    const transfer = await StockTransferModel.findOne({
      _id: id,
      ownerId: user.ownerId,
    }).session(session);
    if (!transfer)
      throw NotFoundException({ message: "Stock transfer not found" });

    // Only Owner or authorized staff assigned to the destination branch can receive
    if (isBranchScopedRole(user.role)) {
      const assigned = new Set((user.assignedBranchIds ?? []).map(String));
      if (!assigned.has(String(transfer.destinationBranchId))) {
        throw ForbiddenException({
          message:
            "Only users assigned to the destination branch can receive this transfer",
        });
      }
      if (
        !user.permissions?.canApproveTransfers &&
        !user.permissions?.canManageTransfers &&
        user.permissions?.canViewInventory === false
      ) {
        throw ForbiddenException({
          message: "Missing permission to receive stock transfers",
        });
      }
    }

    if (
      input.idempotencyKey &&
      (transfer.receiveReceipts ?? []).some(
        (r) => r.idempotencyKey === input.idempotencyKey,
      )
    ) {
      return { transfer: transfer.toObject(), replayed: true };
    }

    if (
      transfer.status !== TransferStatusEnum.IN_TRANSIT &&
      transfer.status !== TransferStatusEnum.PARTIALLY_RECEIVED
    ) {
      throw BadRequestException({
        message: `Cannot receive transfer in status '${transfer.status}'`,
      });
    }

    const plan = computeTransferReceiptPlan({
      transferItems: transfer.items,
      existingDiscrepancies: transfer.discrepancies,
      receiptInputs: input.items,
    });

    const receiptItemsLog = [];

    for (const itemPlan of plan.itemPlans) {
      const itemDoc = transfer.items.find(
        (it) => String(it.medicineId) === itemPlan.medicineId,
      );
      if (!itemDoc) continue;

      if (itemPlan.receivedNow > 0) {
        const [srcStock, existingDstStock] = await Promise.all([
          PharmacyStockModel.findOne({
            ownerId: user.ownerId,
            branchId: transfer.sourceBranchId,
            medicineId: itemDoc.medicineId,
          })
            .session(session)
            .lean(),
          PharmacyStockModel.findOne({
            ownerId: user.ownerId,
            branchId: transfer.destinationBranchId,
            medicineId: itemDoc.medicineId,
          }).session(session),
        ]);

        let dstStock = existingDstStock;
        const dstBefore = dstStock?.availableQuantity ?? 0;

        let totalReceivedCostMinor = 0;
        const createdBatchMoves = [];

        for (const br of itemPlan.batchReceives) {
          // Increment receivedQuantity on the matching source allocation slot
          const allocDoc = (itemDoc.batchAllocations ?? []).find(
            (a) =>
              String(a.batchId) === String(br.batchId) &&
              Number(a.receivedQuantity ?? 0) < Number(a.quantity ?? 0),
          );
          if (allocDoc) {
            allocDoc.receivedQuantity =
              (allocDoc.receivedQuantity ?? 0) + br.quantity;
          }

          const [dstBatch] = await StockBatchModel.create(
            [
              {
                ownerId: user.ownerId,
                branchId: transfer.destinationBranchId,
                medicineId: itemDoc.medicineId,
                supplierId: br.supplierId ?? undefined,
                purchaseInvoiceId: br.purchaseInvoiceId ?? undefined,
                sourceTransferId: transfer._id,
                sourceBatchId: br.batchId ?? null,
                batchNumber: br.batchNumber,
                unitPurchasePriceMinor: br.unitPurchasePriceMinor,
                effectiveUnitCostMinor: br.unitCostMinor,
                sellingPriceSnapshotMinor: br.sellingPriceSnapshotMinor,
                purchaseDiscountPctBps: br.purchaseDiscountPctBps,
                purchaseDiscountRank: br.purchaseDiscountRank,
                originalQuantity: br.quantity,
                bonusQuantity: 0,
                remainingQuantity: br.quantity,
                expiryDate: br.expiryDate,
                status: BatchStatusEnum.ACTIVE,
                createdBy: user._id,
              },
            ],
            { session },
          );

          const batchTotalCost = br.quantity * br.unitCostMinor;
          totalReceivedCostMinor += batchTotalCost;
          createdBatchMoves.push({
            batchId: dstBatch._id,
            quantity: br.quantity,
            unitCostMinor: br.unitCostMinor,
            totalCostMinor: batchTotalCost,
          });
        }

        const newDstWac = computeWeightedAverageCost({
          existingQty: dstBefore,
          existingAvgCostMinor: dstStock?.weightedAvgCostMinor ?? 0,
          incomingQty: itemPlan.receivedNow,
          incomingTotalCostMinor: totalReceivedCostMinor,
        });

        if (!dstStock) {
          const med = await MedicineModel.findById(itemDoc.medicineId)
            .select("defaultSellingPriceMinor defaultStripSellingPriceMinor")
            .lean();
          const threshold = settings.defaultMinStockThreshold ?? 10;
          [dstStock] = await PharmacyStockModel.create(
            [
              {
                ownerId: user.ownerId,
                branchId: transfer.destinationBranchId,
                medicineId: itemDoc.medicineId,
                availableQuantity: itemPlan.receivedNow,
                weightedAvgCostMinor: newDstWac,
                sellingPriceMinor:
                  srcStock?.sellingPriceMinor ??
                  med?.defaultSellingPriceMinor ??
                  0,
                stripSellingPriceMinor:
                  srcStock?.stripSellingPriceMinor ??
                  med?.defaultStripSellingPriceMinor ??
                  0,
                minStockThreshold: threshold,
                stockStatus: computeStockStatus(itemPlan.receivedNow, threshold),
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
          if (
            (!dstStock.stripSellingPriceMinor ||
              dstStock.stripSellingPriceMinor === 0) &&
            srcStock?.stripSellingPriceMinor > 0
          ) {
            dstStock.stripSellingPriceMinor = srcStock.stripSellingPriceMinor;
          }
          await dstStock.save({ session });
        }

        await refreshStockSummary({
          session,
          ownerId: user.ownerId,
          branchId: transfer.destinationBranchId,
          medicineId: itemDoc.medicineId,
          timezone: settings.timezone,
        });

        let runningDst = dstBefore;
        const inMovements = createdBatchMoves.map((m) => {
          const after = runningDst + m.quantity;
          const doc = {
            ownerId: user.ownerId,
            branchId: transfer.destinationBranchId,
            medicineId: itemDoc.medicineId,
            batchId: m.batchId,
            type: StockMovementTypeEnum.TRANSFER_IN,
            quantityDelta: m.quantity,
            balanceBefore: runningDst,
            balanceAfter: after,
            unitCostMinor: m.unitCostMinor,
            totalCostMinor: m.totalCostMinor,
            referenceType: "StockTransfer",
            referenceId: transfer._id,
            reason: `Transfer ${transfer.transferNumber} received`,
            performedBy: user._id,
          };
          runningDst = after;
          return doc;
        });
        if (inMovements.length) {
          await StockMovementModel.create(inMovements, { session, ordered: true });
        }
      }

      itemDoc.receivedQuantity = itemPlan.nextReceivedTotal;
      itemDoc.discrepancyQuantity = itemPlan.nextDiscrepancyTotal;

      if (
        itemPlan.receivedNow > 0 ||
        itemPlan.damagedNow > 0 ||
        itemPlan.missingNow > 0
      ) {
        receiptItemsLog.push({
          medicineId: itemDoc.medicineId,
          receivedQuantity: itemPlan.receivedNow,
          damagedQuantity: itemPlan.damagedNow,
          missingQuantity: itemPlan.missingNow,
        });
      }
    }

    for (const d of plan.newDiscrepancies) {
      transfer.discrepancies.push({
        ...d,
        reportedBy: user._id,
        reportedAt: new Date(),
      });
    }

    transfer.receiveReceipts.push({
      idempotencyKey: input.idempotencyKey ?? null,
      receivedBy: user._id,
      receivedAt: new Date(),
      notes: input.notes ?? null,
      items: receiptItemsLog,
    });

    transfer.receivedBy = user._id;
    transfer.receivedAt = new Date();
    transfer.status = plan.nextStatus;
    if (plan.nextStatus === TransferStatusEnum.COMPLETED) {
      transfer.completedBy = user._id;
      transfer.completedAt = new Date();
    }

    await transfer.save({ session });

    await logActivity({
      ownerId: user.ownerId,
      branchId: transfer.destinationBranchId,
      userId: user._id,
      action:
        plan.nextStatus === TransferStatusEnum.COMPLETED
          ? ActivityActionEnum.TRANSFER_COMPLETED
          : ActivityActionEnum.TRANSFER_RECEIVED,
      entityType: "StockTransfer",
      entityId: transfer._id,
      newValues: {
        transferNumber: transfer.transferNumber,
        status: plan.nextStatus,
        totalReceivedNow: plan.totalReceivedNow,
        totalDiscrepanciesNow: plan.totalDiscrepanciesNow,
      },
      reason: input.notes ?? undefined,
      ip,
      session,
    });

    return {
      transfer: transfer.toObject(),
      plan,
      replayed: false,
    };
  });

  if (!outcome.replayed) {
    const tDoc = outcome.transfer;
    const isPartial = tDoc.status === TransferStatusEnum.PARTIALLY_RECEIVED;
    const hasNewDisc = (outcome.plan?.totalDiscrepanciesNow ?? 0) > 0;

    if (hasNewDisc) {
      await notifyTransferEvent({
        ownerId: user.ownerId,
        branchId: tDoc.sourceBranchId,
        transferId: tDoc._id,
        eventKey: `discrepancy:${tDoc.discrepancies.length}`,
        type: NotificationTypeEnum.TRANSFER_DISCREPANCY,
        title: `Transfer Discrepancy — ${tDoc.transferNumber}`,
        titleAr: `فرق استلام في التحويل ${tDoc.transferNumber}`,
        message: `${outcome.plan.totalDiscrepanciesNow} unit(s) reported missing or damaged on receipt.`,
        messageAr: `تم تسجيل فرق (${outcome.plan.totalDiscrepanciesNow} وحدة تالفة أو مفقودة) عند الاستلام.`,
        severity: "warning",
      });
    }

    await notifyTransferEvent({
      ownerId: user.ownerId,
      branchId: tDoc.sourceBranchId,
      transferId: tDoc._id,
      eventKey: isPartial
        ? `partial_received:${tDoc.receiveReceipts.length}`
        : "received_completed",
      type: isPartial
        ? NotificationTypeEnum.TRANSFER_PARTIAL_RECEIVED
        : NotificationTypeEnum.TRANSFER_RECEIVED,
      title: isPartial
        ? `Transfer ${tDoc.transferNumber} Partially Received`
        : `Transfer ${tDoc.transferNumber} Completed`,
      titleAr: isPartial
        ? `استلام جزئي للتحويل ${tDoc.transferNumber}`
        : `اكتمل استلام التحويل ${tDoc.transferNumber}`,
      message: isPartial
        ? `Received ${outcome.plan.totalReceivedNow} unit(s). Remaining units still open.`
        : `All transferred stock has been received and reconciled.`,
      messageAr: isPartial
        ? `تم استلام ${outcome.plan.totalReceivedNow} وحدة وما زالت هناك كميات قيد التسوية.`
        : `تم استلام ومطابقة جميع كميات التحويل بنجاح.`,
    });

    const affectedPairs = [];
    for (const it of tDoc.items ?? []) {
      affectedPairs.push(
        { branchId: tDoc.sourceBranchId, medicineId: it.medicineId },
        { branchId: tDoc.destinationBranchId, medicineId: it.medicineId },
      );
    }
    await scheduleForecastRecalculation({
      ownerId: user.ownerId,
      pairs: affectedPairs,
    });
  }

  return getTransferById(outcome.transfer._id, user);
};

/**
 * Authorized discrepancy resolution workflow:
 * - `write_off` / `accepted_loss`: records controlled StockAdjustmentModel loss (never alters sales/cash)
 * - `return_to_source`: restores unreceived units back to the source branch batch
 * - `found_received`: receives the previously missing units into the destination branch
 */
export const resolveTransferDiscrepancy = async (
  id,
  discrepancyId,
  input,
  user,
  ip,
) => {
  assertTransferApprover(user);
  const settings = await getTenantSettings(user.ownerId);

  const resolved = await runInTransaction(async (session) => {
    const transfer = await StockTransferModel.findOne({
      _id: id,
      ownerId: user.ownerId,
    }).session(session);
    if (!transfer)
      throw NotFoundException({ message: "Stock transfer not found" });

    const disc = transfer.discrepancies.id(discrepancyId);
    if (!disc)
      throw NotFoundException({ message: "Transfer discrepancy not found" });
    if (disc.status === "resolved") {
      throw BadRequestException({ message: "Discrepancy is already resolved" });
    }

    const qty = (disc.missingQuantity ?? 0) + (disc.damagedQuantity ?? 0);
    const itemDoc = transfer.items.find(
      (it) => String(it.medicineId) === String(disc.medicineId),
    );
    const refAlloc = itemDoc?.batchAllocations?.[0] ?? null;
    const unitCost =
      refAlloc?.effectiveUnitCostMinor ?? refAlloc?.unitCostMinor ?? 0;

    if (
      input.resolutionType === TransferDiscrepancyResolutionEnum.WRITE_OFF ||
      input.resolutionType === TransferDiscrepancyResolutionEnum.ACCEPTED_LOSS
    ) {
      await StockAdjustmentModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: transfer.sourceBranchId,
            medicineId: disc.medicineId,
            batchId: refAlloc?.batchId ?? undefined,
            adjustmentType:
              (disc.damagedQuantity ?? 0) >= (disc.missingQuantity ?? 0)
                ? StockAdjustmentTypeEnum.DAMAGED
                : StockAdjustmentTypeEnum.MISSING,
            quantityDelta: -qty,
            unitCostMinor: unitCost,
            totalCostImpactMinor: qty * unitCost,
            reason: `Transfer ${transfer.transferNumber} discrepancy (${input.resolutionType}): ${input.resolutionNotes}`,
            performedBy: user._id,
          },
        ],
        { session },
      );
    } else if (
      input.resolutionType ===
      TransferDiscrepancyResolutionEnum.RETURN_TO_SOURCE
    ) {
      const srcStock = await PharmacyStockModel.findOne({
        ownerId: user.ownerId,
        branchId: transfer.sourceBranchId,
        medicineId: disc.medicineId,
      }).session(session);
      const beforeQty = srcStock?.availableQuantity ?? 0;

      if (refAlloc?.batchId) {
        await StockBatchModel.findOneAndUpdate(
          { _id: refAlloc.batchId, ownerId: user.ownerId },
          {
            $inc: { remainingQuantity: qty },
            $set: { status: BatchStatusEnum.ACTIVE },
          },
          { session },
        );
      }
      const refreshedSrc = await refreshStockSummary({
        session,
        ownerId: user.ownerId,
        branchId: transfer.sourceBranchId,
        medicineId: disc.medicineId,
        timezone: settings.timezone,
      });
      await StockMovementModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: transfer.sourceBranchId,
            medicineId: disc.medicineId,
            batchId: refAlloc?.batchId ?? null,
            type: StockMovementTypeEnum.TRANSFER_IN,
            quantityDelta: qty,
            balanceBefore: beforeQty,
            balanceAfter: refreshedSrc?.availableQuantity ?? beforeQty + qty,
            unitCostMinor: unitCost,
            totalCostMinor: qty * unitCost,
            referenceType: "StockTransfer",
            referenceId: transfer._id,
            reason: `Transfer ${transfer.transferNumber} discrepancy returned to source: ${input.resolutionNotes}`,
            performedBy: user._id,
          },
        ],
        { session },
      );
    } else if (
      input.resolutionType === TransferDiscrepancyResolutionEnum.FOUND_RECEIVED
    ) {
      const dstStock = await PharmacyStockModel.findOne({
        ownerId: user.ownerId,
        branchId: transfer.destinationBranchId,
        medicineId: disc.medicineId,
      }).session(session);
      const beforeQty = dstStock?.availableQuantity ?? 0;
      const [dstBatch] = await StockBatchModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: transfer.destinationBranchId,
            medicineId: disc.medicineId,
            supplierId: refAlloc?.supplierId ?? undefined,
            purchaseInvoiceId: refAlloc?.purchaseInvoiceId ?? undefined,
            sourceTransferId: transfer._id,
            sourceBatchId: refAlloc?.batchId ?? null,
            batchNumber: refAlloc?.batchNumber ?? `TRF-${transfer.transferNumber}`,
            unitPurchasePriceMinor: refAlloc?.unitPurchasePriceMinor ?? unitCost,
            effectiveUnitCostMinor: unitCost,
            sellingPriceSnapshotMinor: refAlloc?.sellingPriceSnapshotMinor ?? null,
            purchaseDiscountPctBps: refAlloc?.purchaseDiscountPctBps ?? null,
            purchaseDiscountRank: refAlloc?.purchaseDiscountRank ?? null,
            originalQuantity: qty,
            bonusQuantity: 0,
            remainingQuantity: qty,
            expiryDate:
              refAlloc?.expiryDate ?? new Date(Date.now() + 365 * 86_400_000),
            status: BatchStatusEnum.ACTIVE,
            createdBy: user._id,
          },
        ],
        { session },
      );
      if (!dstStock) {
        await PharmacyStockModel.create(
          [
            {
              ownerId: user.ownerId,
              branchId: transfer.destinationBranchId,
              medicineId: disc.medicineId,
              availableQuantity: qty,
              weightedAvgCostMinor: unitCost,
              sellingPriceMinor: refAlloc?.sellingPriceSnapshotMinor ?? 0,
              minStockThreshold: settings.defaultMinStockThreshold ?? 10,
              stockStatus: computeStockStatus(
                qty,
                settings.defaultMinStockThreshold ?? 10,
              ),
            },
          ],
          { session },
        );
      }
      const refreshedDst = await refreshStockSummary({
        session,
        ownerId: user.ownerId,
        branchId: transfer.destinationBranchId,
        medicineId: disc.medicineId,
        timezone: settings.timezone,
      });
      if (itemDoc) {
        itemDoc.receivedQuantity = (itemDoc.receivedQuantity ?? 0) + qty;
        itemDoc.discrepancyQuantity = Math.max(
          0,
          (itemDoc.discrepancyQuantity ?? 0) - qty,
        );
      }
      await StockMovementModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: transfer.destinationBranchId,
            medicineId: disc.medicineId,
            batchId: dstBatch._id,
            type: StockMovementTypeEnum.TRANSFER_IN,
            quantityDelta: qty,
            balanceBefore: beforeQty,
            balanceAfter: refreshedDst?.availableQuantity ?? beforeQty + qty,
            unitCostMinor: unitCost,
            totalCostMinor: qty * unitCost,
            referenceType: "StockTransfer",
            referenceId: transfer._id,
            reason: `Transfer ${transfer.transferNumber} discrepancy found & received: ${input.resolutionNotes}`,
            performedBy: user._id,
          },
        ],
        { session },
      );
    }

    disc.status = "resolved";
    disc.resolutionType = input.resolutionType;
    disc.resolutionNotes = input.resolutionNotes;
    disc.resolvedBy = user._id;
    disc.resolvedAt = new Date();

    const anyOpenDisc = transfer.discrepancies.some((d) => d.status === "open");
    const anyRemainingUnreceived = transfer.items.some((it) => {
      const dispatched = it.dispatchedQuantity ?? it.quantity;
      return dispatched - (it.receivedQuantity ?? 0) - (it.discrepancyQuantity ?? 0) > 0;
    });

    if (!anyOpenDisc && !anyRemainingUnreceived) {
      transfer.status = TransferStatusEnum.COMPLETED;
      transfer.completedBy = user._id;
      transfer.completedAt = new Date();
    }

    await transfer.save({ session });

    await logActivity({
      ownerId: user.ownerId,
      branchId: transfer.destinationBranchId,
      userId: user._id,
      action: ActivityActionEnum.TRANSFER_DISCREPANCY_RESOLVED,
      entityType: "StockTransfer",
      entityId: transfer._id,
      newValues: {
        transferNumber: transfer.transferNumber,
        discrepancyId: String(discrepancyId),
        resolutionType: input.resolutionType,
        quantity: qty,
        transferStatus: transfer.status,
      },
      reason: input.resolutionNotes,
      ip,
      session,
    });

    return transfer.toObject();
  });

  await scheduleForecastRecalculation({
    ownerId: user.ownerId,
    pairs: resolved.items.flatMap((it) => [
      { branchId: resolved.sourceBranchId, medicineId: it.medicineId },
      { branchId: resolved.destinationBranchId, medicineId: it.medicineId },
    ]),
  });

  return getTransferById(resolved._id, user);
};

/**
 * Cancels a transfer safely:
 * - For `draft | requested | approved`: no stock was moved yet.
 * - For `in_transit`: Owner-only atomic reversal returning every dispatched batch back to source branch!
 */
export const cancelTransfer = async (id, input, user, ip) => {
  const settings = await getTenantSettings(user.ownerId);

  const cancelled = await runInTransaction(async (session) => {
    const transfer = await StockTransferModel.findOne({
      _id: id,
      ownerId: user.ownerId,
    }).session(session);
    if (!transfer)
      throw NotFoundException({ message: "Stock transfer not found" });

    assertStaffBranchOverlap(user, [
      transfer.sourceBranchId,
      transfer.destinationBranchId,
    ]);

    const isInTransit = transfer.status === TransferStatusEnum.IN_TRANSIT;
    const isPreDispatch = [
      TransferStatusEnum.DRAFT,
      TransferStatusEnum.REQUESTED,
      TransferStatusEnum.APPROVED,
    ].includes(transfer.status);

    if (!isPreDispatch && !isInTransit) {
      throw BadRequestException({
        message: `Cannot cancel transfer in status '${transfer.status}'`,
      });
    }

    if (isInTransit) {
      if (user.role !== RoleEnum.OWNER) {
        throw ForbiddenException({
          message: "Only the Pharmacy Owner can cancel an in-transit transfer",
        });
      }
      // Return every dispatched batch back to source branch atomically
      for (const item of transfer.items) {
        const srcStock = await PharmacyStockModel.findOne({
          ownerId: user.ownerId,
          branchId: transfer.sourceBranchId,
          medicineId: item.medicineId,
        }).session(session);
        let runningSrc = srcStock?.availableQuantity ?? 0;

        for (const alloc of item.batchAllocations ?? []) {
          const returnQty = Math.max(
            0,
            (alloc.quantity ?? 0) - (alloc.receivedQuantity ?? 0),
          );
          if (returnQty <= 0) continue;
          if (alloc.batchId) {
            await StockBatchModel.findOneAndUpdate(
              { _id: alloc.batchId, ownerId: user.ownerId },
              {
                $inc: { remainingQuantity: returnQty },
                $set: { status: BatchStatusEnum.ACTIVE },
              },
              { session },
            );
          }
          const unitCost =
            alloc.effectiveUnitCostMinor ?? alloc.unitCostMinor ?? 0;
          const after = runningSrc + returnQty;
          await StockMovementModel.create(
            [
              {
                ownerId: user.ownerId,
                branchId: transfer.sourceBranchId,
                medicineId: item.medicineId,
                batchId: alloc.batchId ?? null,
                type: StockMovementTypeEnum.TRANSFER_IN,
                quantityDelta: returnQty,
                balanceBefore: runningSrc,
                balanceAfter: after,
                unitCostMinor: unitCost,
                totalCostMinor: returnQty * unitCost,
                referenceType: "StockTransfer",
                referenceId: transfer._id,
                reason: `Transfer ${transfer.transferNumber} cancelled in transit: ${input.reason}`,
                performedBy: user._id,
              },
            ],
            { session },
          );
          runningSrc = after;
        }

        await refreshStockSummary({
          session,
          ownerId: user.ownerId,
          branchId: transfer.sourceBranchId,
          medicineId: item.medicineId,
          timezone: settings.timezone,
        });
      }
    } else if (
      isBranchScopedRole(user.role) &&
      String(transfer.requestedBy) !== String(user._id)
    ) {
      assertTransferApprover(user);
    }

    const prevStatus = transfer.status;
    transfer.status = TransferStatusEnum.CANCELLED;
    transfer.cancelledBy = user._id;
    transfer.cancelledAt = new Date();
    transfer.cancelReason = input.reason;
    await transfer.save({ session });

    await logActivity({
      ownerId: user.ownerId,
      branchId: transfer.sourceBranchId,
      userId: user._id,
      action: ActivityActionEnum.TRANSFER_CANCELLED,
      entityType: "StockTransfer",
      entityId: transfer._id,
      oldValues: { status: prevStatus },
      newValues: {
        transferNumber: transfer.transferNumber,
        status: TransferStatusEnum.CANCELLED,
        returnedInTransitStock: isInTransit,
      },
      reason: input.reason,
      ip,
      session,
    });

    return { transfer: transfer.toObject(), prevStatus };
  });

  await notifyTransferEvent({
    ownerId: user.ownerId,
    branchId: cancelled.transfer.destinationBranchId,
    transferId: cancelled.transfer._id,
    eventKey: "cancelled",
    type: NotificationTypeEnum.TRANSFER_CANCELLED,
    title: `Transfer ${cancelled.transfer.transferNumber} Cancelled`,
    titleAr: `تم إلغاء التحويل ${cancelled.transfer.transferNumber}`,
    message: `Cancelled: ${input.reason}`,
    messageAr: `تم الإلغاء: ${input.reason}`,
    severity: "warning",
  });

  if (
    cancelled.prevStatus === TransferStatusEnum.APPROVED ||
    cancelled.prevStatus === TransferStatusEnum.IN_TRANSIT
  ) {
    await scheduleForecastRecalculation({
      ownerId: user.ownerId,
      pairs: cancelled.transfer.items.flatMap((it) => [
        { branchId: cancelled.transfer.sourceBranchId, medicineId: it.medicineId },
        {
          branchId: cancelled.transfer.destinationBranchId,
          medicineId: it.medicineId,
        },
      ]),
    });
  }

  return getTransferById(cancelled.transfer._id, user);
};

/**
 * Backward-compatible 1-click completion (e.g. Owner quick-complete):
 * Dispatches if pre-dispatch, then performs full receiving so source & destination reconcile cleanly.
 */
export const completeTransfer = async (id, user, ip) => {
  assertTransferApprover(user);
  const current = await StockTransferModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  }).lean();
  if (!current)
    throw NotFoundException({ message: "Stock transfer not found" });

  let ready = current;
  if (
    [
      TransferStatusEnum.DRAFT,
      TransferStatusEnum.REQUESTED,
      TransferStatusEnum.APPROVED,
    ].includes(current.status)
  ) {
    ready = await dispatchTransfer(
      id,
      { idempotencyKey: `complete-dispatch-${id}` },
      user,
      ip,
    );
  }

  if (
    ready.status === TransferStatusEnum.IN_TRANSIT ||
    ready.status === TransferStatusEnum.PARTIALLY_RECEIVED
  ) {
    const items = (ready.items ?? [])
      .map((it) => {
        const dispatched = it.dispatchedQuantity ?? it.quantity;
        const remaining = Math.max(
          0,
          dispatched - (it.receivedQuantity ?? 0) - (it.discrepancyQuantity ?? 0),
        );
        return {
          medicineId: String(it.medicineId?._id ?? it.medicineId),
          receivedQuantity: remaining,
          damagedQuantity: 0,
          missingQuantity: 0,
        };
      })
      .filter((it) => it.receivedQuantity > 0);

    if (items.length) {
      return receiveTransfer(
        id,
        { items, idempotencyKey: `complete-receive-${id}` },
        user,
        ip,
      );
    }
  }

  return getTransferById(id, user);
};

export const rejectTransfer = async (id, input, user, ip) => {
  assertTransferApprover(user);
  const transfer = await StockTransferModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!transfer)
    throw NotFoundException({ message: "Stock transfer not found" });
  assertStaffBranchOverlap(user, [
    transfer.sourceBranchId,
    transfer.destinationBranchId,
  ]);
  const wasApproved = transfer.status === TransferStatusEnum.APPROVED;
  if (
    transfer.status !== TransferStatusEnum.REQUESTED &&
    transfer.status !== TransferStatusEnum.APPROVED &&
    transfer.status !== TransferStatusEnum.DRAFT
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
    newValues: {
      transferNumber: transfer.transferNumber,
      status: TransferStatusEnum.REJECTED,
    },
    ip,
  });

  await notifyTransferEvent({
    ownerId: user.ownerId,
    branchId: transfer.destinationBranchId,
    transferId: transfer._id,
    eventKey: "rejected",
    type: NotificationTypeEnum.TRANSFER_REJECTED,
    title: `Transfer ${transfer.transferNumber} Rejected`,
    titleAr: `تم رفض التحويل ${transfer.transferNumber}`,
    message: `Rejected: ${input.reason}`,
    messageAr: `تم الرفض: ${input.reason}`,
    severity: "warning",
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

  return getTransferById(transfer._id, user);
};
