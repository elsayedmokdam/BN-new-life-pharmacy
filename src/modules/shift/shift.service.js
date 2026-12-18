import {
  ActivityActionEnum,
  CashDirectionEnum,
  CashTransactionTypeEnum,
  DiscrepancyStatusEnum,
  NotificationTypeEnum,
  PaymentMethodEnum,
  RoleEnum,
  ShiftStatusEnum,
  isBranchScopedRole,
} from "../../common/enum/index.js";
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { runInTransaction } from "../../common/services/db.transaction.js";
import { notifyOwner } from "../../common/services/notification.service.js";
import {
  buildMeta,
  combineDateTime,
  parsePagination,
} from "../../common/utils/index.js";
import {
  CashTransactionModel,
  ShiftHandoverModel,
  ShiftModel,
} from "../../DB/models/index.js";
import { assertBranchAccess } from "../../middleware/authorization.middleware.js";
import { computeHandoverReconciliation } from "../accounting/costing.calc.js";
import { formatMinor } from "../accounting/money.js";
import {
  serializeActiveShift,
  serializeHandoverResult,
} from "./shift.serializer.js";
import { linkOpenedShiftToAttendance } from "./attendance.service.js";

export const getCurrentShift = async (query, user) => {
  const filter = { ownerId: user.ownerId, status: ShiftStatusEnum.OPEN };
  if (query.branchId) {
    await assertBranchAccess(user, query.branchId, { requireActive: false });
    filter.branchId = query.branchId;
  } else if (isBranchScopedRole(user.role)) {
    filter.branchId = { $in: user.assignedBranchIds };
  }
  const shift = await ShiftModel.findOne(filter)
    .populate("branchId", "name")
    .populate("employeeId", "fullName")
    .lean();
  return serializeActiveShift(shift, user.role);
};

export const openShift = async ({ branchId, openingCashMinor }, user, ip) => {
  await assertBranchAccess(user, branchId, { requireActive: true });

  const existing = await ShiftModel.findOne({
    branchId,
    status: ShiftStatusEnum.OPEN,
  }).lean();
  if (existing) {
    throw ConflictException({
      message:
        "This branch already has an open shift. Complete cash handover before opening a new shift.",
    });
  }

  try {
    const [shift] = await ShiftModel.create([
      {
        ownerId: user.ownerId,
        branchId,
        employeeId: user._id,
        status: ShiftStatusEnum.OPEN,
        openingCashMinor,
        openedAt: new Date(),
      },
    ]);

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId,
      action: ActivityActionEnum.SHIFT_OPENED,
      entityType: "shift",
      entityId: shift._id,
      newValues: { openingCashMinor },
      ip,
    });

    await linkOpenedShiftToAttendance({
      shift,
      ownerId: user.ownerId,
    }).catch((err) => {
      console.error("Failed to link shift to attendance:", err.message);
    });

    const populated = await ShiftModel.findById(shift._id)
      .populate("branchId", "name")
      .populate("employeeId", "fullName")
      .lean();
    return serializeActiveShift(populated, user.role);
  } catch (e) {
    if (e.code === 11000) {
      throw ConflictException({
        message: "This branch already has an open shift",
      });
    }
    throw e;
  }
};

export const recordCashMovement = async (
  shiftId,
  { type, amountMinor, reason },
  user,
  ip,
) => {
  const shift = await ShiftModel.findOne({
    _id: shiftId,
    ownerId: user.ownerId,
    status: ShiftStatusEnum.OPEN,
  }).lean();
  if (!shift) throw NotFoundException({ message: "Active shift not found" });
  await assertBranchAccess(user, shift.branchId, { requireActive: true });

  if (
    isBranchScopedRole(user.role) &&
    String(shift.employeeId) !== String(user._id)
  ) {
    throw ForbiddenException({
      message: "You can only record cash movements on your own active shift",
    });
  }

  const isDeposit = type === "deposit";
  const txDoc = await runInTransaction(async (session) => {
    const updatedShift = await ShiftModel.findOneAndUpdate(
      { _id: shift._id, status: ShiftStatusEnum.OPEN },
      {
        $inc: isDeposit
          ? { cashDepositsTotalMinor: amountMinor }
          : { cashWithdrawalsTotalMinor: amountMinor },
      },
      { new: true, session },
    );
    if (!updatedShift) {
      throw ConflictException({ message: "Shift is no longer open" });
    }

    const [tx] = await CashTransactionModel.create(
      [
        {
          ownerId: user.ownerId,
          branchId: shift.branchId,
          shiftId: shift._id,
          type: isDeposit
            ? CashTransactionTypeEnum.DEPOSIT
            : CashTransactionTypeEnum.WITHDRAWAL,
          direction: isDeposit ? CashDirectionEnum.IN : CashDirectionEnum.OUT,
          paymentMethod: PaymentMethodEnum.CASH,
          amountMinor,
          description: reason,
          performedBy: user._id,
        },
      ],
      { session },
    );

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: shift.branchId,
      action: ActivityActionEnum.CASH_MOVEMENT_RECORDED,
      entityType: "cash_transaction",
      entityId: tx._id,
      newValues: { type, amountMinor, paymentMethod: PaymentMethodEnum.CASH },
      reason,
      ip,
      session,
    });

    return tx.toObject();
  });

  return txDoc;
};

/**
 * BLIND CASH HANDOVER (BR-11, BR-12, Section 9.3):
 * Atomically closes the shift, calculates Expected Cash & Difference internally,
 * notifies Owner of discrepancies, and returns a strictly blind receipt to Staff.
 */
export const submitBlindHandover = async (
  shiftId,
  { actualCashMinor, notes, idempotencyKey },
  user,
  ip,
) => {
  if (idempotencyKey) {
    const existing = await ShiftHandoverModel.findOne({
      employeeId: user._id,
      idempotencyKey,
    }).lean();
    if (existing) return serializeHandoverResult(existing, user.role);
  }

  const shift = await ShiftModel.findOne({
    _id: shiftId,
    ownerId: user.ownerId,
  }).lean();
  if (!shift) throw NotFoundException({ message: "Shift not found" });
  await assertBranchAccess(user, shift.branchId, { requireActive: false });

  if (
    isBranchScopedRole(user.role) &&
    String(shift.employeeId) !== String(user._id)
  ) {
    throw ForbiddenException({
      message: "You can only perform handover for your own active shift",
    });
  }

  const now = new Date();
  const handover = await runInTransaction(async (session) => {
    const closedShift = await ShiftModel.findOneAndUpdate(
      { _id: shift._id, ownerId: user.ownerId, status: ShiftStatusEnum.OPEN },
      { $set: { status: ShiftStatusEnum.CLOSED, closedAt: now } },
      { new: true, session },
    ).lean();

    if (!closedShift) {
      throw ConflictException({
        message: "This shift has already been closed and handed over",
      });
    }

    const { expectedCashMinor, differenceMinor, discrepancyStatus } =
      computeHandoverReconciliation({
        openingCashMinor: closedShift.openingCashMinor,
        cashSalesTotalMinor: closedShift.cashSalesTotalMinor,
        cashCollectionsTotalMinor: closedShift.cashCollectionsTotalMinor ?? 0,
        cashDepositsTotalMinor: closedShift.cashDepositsTotalMinor,
        cashRefundsTotalMinor: closedShift.cashRefundsTotalMinor,
        cashExpensesTotalMinor: closedShift.cashExpensesTotalMinor,
        cashWithdrawalsTotalMinor: closedShift.cashWithdrawalsTotalMinor,
        actualCashMinor,
      });

    const [ho] = await ShiftHandoverModel.create(
      [
        {
          ownerId: user.ownerId,
          branchId: closedShift.branchId,
          shiftId: closedShift._id,
          employeeId: closedShift.employeeId,
          openingCashMinor: closedShift.openingCashMinor,
          cashSalesTotalMinor: closedShift.cashSalesTotalMinor,
          cashCollectionsTotalMinor: closedShift.cashCollectionsTotalMinor ?? 0,
          cashRefundsTotalMinor: closedShift.cashRefundsTotalMinor,
          cashExpensesTotalMinor: closedShift.cashExpensesTotalMinor,
          cashDepositsTotalMinor: closedShift.cashDepositsTotalMinor,
          cashWithdrawalsTotalMinor: closedShift.cashWithdrawalsTotalMinor,
          expectedCashMinor,
          actualCashMinor,
          differenceMinor,
          discrepancyStatus,
          notes,
          handedOverAt: now,
          idempotencyKey,
        },
      ],
      { session },
    );

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: closedShift.branchId,
      action: ActivityActionEnum.SHIFT_HANDOVER_COMPLETED,
      entityType: "shift_handover",
      entityId: ho._id,
      newValues: {
        shiftId: closedShift._id,
        actualCashMinor,
        expectedCashMinor,
        differenceMinor,
        discrepancyStatus,
      },
      reason: notes,
      ip,
      session,
    });

    return ho.toObject();
  });

  // Notify Owner ONLY (never notify Staff of discrepancy!)
  const isDiscrepancy =
    handover.discrepancyStatus !== DiscrepancyStatusEnum.BALANCED;
  await notifyOwner({
    ownerId: user.ownerId,
    branchId: handover.branchId,
    type: isDiscrepancy
      ? NotificationTypeEnum.CASH_DISCREPANCY
      : NotificationTypeEnum.SHIFT_HANDOVER,
    title: isDiscrepancy
      ? `Cash ${handover.discrepancyStatus === DiscrepancyStatusEnum.SHORTAGE ? "Shortage" : "Surplus"} Detected`
      : "Shift Handover Completed",
    titleAr: isDiscrepancy
      ? handover.discrepancyStatus === DiscrepancyStatusEnum.SHORTAGE
        ? "تنبيه عجز نقدي في الوردية"
        : "تنبيه زيادة نقدية في الوردية"
      : "تم تسليم الوردية",
    message: `${user.fullName} completed handover. Actual: ${formatMinor(handover.actualCashMinor)}, Expected: ${formatMinor(handover.expectedCashMinor)}, Diff: ${formatMinor(handover.differenceMinor)}.`,
    messageAr: `أنهى ${user.fullName} تسليم الوردية. الفعلي: ${formatMinor(handover.actualCashMinor)}، المتوقع: ${formatMinor(handover.expectedCashMinor)}، الفرق: ${formatMinor(handover.differenceMinor)}.`,
    severity: isDiscrepancy ? "critical" : "info",
    entityType: "shift_handover",
    entityId: handover._id,
  });

  return serializeHandoverResult(handover, user.role);
};

/** OWNER ONLY: full handover reconciliation report (BR-12). */
export const listHandovers = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["handedOverAt", "differenceMinor", "actualCashMinor"],
    defaultSort: "handedOverAt:desc",
  });
  const filter = { ownerId: user.ownerId };
  if (query.branchId) filter.branchId = query.branchId;
  if (query.employeeId) filter.employeeId = query.employeeId;
  if (query.discrepancyStatus) filter.discrepancyStatus = query.discrepancyStatus;
  if (query.from || query.to) {
    filter.handedOverAt = {};
    if (query.from) filter.handedOverAt.$gte = combineDateTime(query.from);
    if (query.to) filter.handedOverAt.$lte = combineDateTime(query.to, "23:59");
  }

  const [rows, total] = await Promise.all([
    ShiftHandoverModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate("employeeId", "fullName email")
      .lean(),
    ShiftHandoverModel.countDocuments(filter),
  ]);

  return { count: rows.length, data: rows, meta: buildMeta({ ...p, total }) };
};

export const listShifts = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["openedAt", "closedAt", "status"],
    defaultSort: "openedAt:desc",
  });
  const filter = { ownerId: user.ownerId };
  if (query.branchId) filter.branchId = query.branchId;
  if (query.employeeId) filter.employeeId = query.employeeId;
  if (query.status) filter.status = query.status;
  if (query.from || query.to) {
    filter.openedAt = {};
    if (query.from) filter.openedAt.$gte = combineDateTime(query.from);
    if (query.to) filter.openedAt.$lte = combineDateTime(query.to, "23:59");
  }

  const [rows, total] = await Promise.all([
    ShiftModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate("employeeId", "fullName email")
      .lean(),
    ShiftModel.countDocuments(filter),
  ]);

  return { count: rows.length, data: rows, meta: buildMeta({ ...p, total }) };
};

export const getShiftDetail = async (id, user) => {
  const shift = await ShiftModel.findOne({ _id: id, ownerId: user.ownerId })
    .populate("branchId", "name")
    .populate("employeeId", "fullName email")
    .lean();
  if (!shift) throw NotFoundException({ message: "Shift not found" });

  const [handover, cashTransactions] = await Promise.all([
    ShiftHandoverModel.findOne({ shiftId: shift._id }).lean(),
    CashTransactionModel.find({ shiftId: shift._id })
      .sort({ createdAt: 1 })
      .populate("performedBy", "fullName")
      .lean(),
  ]);

  return { shift, handover, cashTransactions };
};
