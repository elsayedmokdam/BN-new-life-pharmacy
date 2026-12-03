import { RoleEnum } from "../../common/enum/index.js";

/**
 * BLIND HANDOVER GUARANTEE (BR-11, BR-12):
 * Staff NEVER see cash sales totals, expected cash, or shortage/surplus differences.
 */
export const serializeActiveShift = (shift, role) => {
  if (!shift) return null;
  const base = {
    _id: shift._id,
    branchId: shift.branchId?._id ?? shift.branchId,
    branch: shift.branchId?.name
      ? { _id: shift.branchId._id, name: shift.branchId.name }
      : undefined,
    employeeId: shift.employeeId?._id ?? shift.employeeId,
    employee: shift.employeeId?.fullName
      ? { _id: shift.employeeId._id, fullName: shift.employeeId.fullName }
      : undefined,
    status: shift.status,
    openedAt: shift.openedAt,
    closedAt: shift.closedAt,
  };

  if (role === RoleEnum.OWNER) {
    base.openingCashMinor = shift.openingCashMinor;
    base.cashSalesTotalMinor = shift.cashSalesTotalMinor;
    base.cashRefundsTotalMinor = shift.cashRefundsTotalMinor;
    base.cashExpensesTotalMinor = shift.cashExpensesTotalMinor;
    base.cashDepositsTotalMinor = shift.cashDepositsTotalMinor;
    base.cashWithdrawalsTotalMinor = shift.cashWithdrawalsTotalMinor;
    base.salesCount = shift.salesCount;
    base.returnsCount = shift.returnsCount;
  }
  return base;
};

/**
 * Returns blind confirmation payload for Staff; full reconciliation ONLY for Owner.
 */
export const serializeHandoverResult = (handover, role) => {
  if (role !== RoleEnum.OWNER) {
    return {
      _id: handover._id,
      shiftId: handover.shiftId,
      branchId: handover.branchId,
      actualCashMinor: handover.actualCashMinor,
      notes: handover.notes,
      handedOverAt: handover.handedOverAt,
      status: "submitted",
    };
  }
  return handover;
};
