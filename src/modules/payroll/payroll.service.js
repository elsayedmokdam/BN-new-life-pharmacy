import {
  ActivityActionEnum,
  CashDirectionEnum,
  CashTransactionTypeEnum,
  DeductionTreatmentEnum,
  EmployeeAdjustmentStatusEnum,
  EmployeeAdjustmentTypeEnum,
  ExpenseGroupEnum,
  ExpenseSourceTypeEnum,
  NotificationTypeEnum,
  PaymentMethodEnum,
  RoleEnum,
  ShiftStatusEnum,
  BRANCH_SCOPED_ROLES,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { runInTransaction } from "../../common/services/db.transaction.js";
import { notifyUser } from "../../common/services/notification.service.js";
import {
  buildMeta,
  combineDateTime,
  parsePagination,
  toObjectId,
} from "../../common/utils/index.js";
import {
  CashTransactionModel,
  EmployeeAdjustmentModel,
  EmployeePayrollPaymentModel,
  EmployeeSalaryProfileModel,
  ExpenseCategoryModel,
  ExpenseModel,
  nextSequence,
  PharmacyModel,
  ShiftModel,
  UserModel,
} from "../../DB/models/index.js";
import { formatMinor } from "../accounting/money.js";

/**
 * Pure compensation summary calculator separating:
 * - Approved compensation (bonuses / salary-offset deductions / cash recoveries)
 * - Unpaid approved liabilities
 * - Actual cash paid out
 */
export const computeEmployeeCompensationSummary = ({
  salaryProfile = null,
  adjustments = [],
  payments = [],
}) => {
  let approvedBonusesMinor = 0;
  let unpaidApprovedBonusesMinor = 0;
  let approvedSalaryOffsetDeductionsMinor = 0;
  let unpaidSalaryOffsetDeductionsMinor = 0;
  let approvedCashRecoveriesMinor = 0;
  let pendingApprovalsCount = 0;

  for (const adj of adjustments) {
    if (adj.status === EmployeeAdjustmentStatusEnum.PENDING_APPROVAL) {
      pendingApprovalsCount += 1;
      continue;
    }
    const isEffective =
      adj.status === EmployeeAdjustmentStatusEnum.APPROVED ||
      adj.status === EmployeeAdjustmentStatusEnum.PAID;
    if (!isEffective) continue;

    if (adj.type === EmployeeAdjustmentTypeEnum.BONUS) {
      approvedBonusesMinor += adj.amountMinor;
      if (adj.status === EmployeeAdjustmentStatusEnum.APPROVED) {
        unpaidApprovedBonusesMinor += adj.amountMinor;
      }
    } else if (adj.type === EmployeeAdjustmentTypeEnum.DEDUCTION) {
      if (adj.deductionTreatment === DeductionTreatmentEnum.CASH_RECOVERY) {
        approvedCashRecoveriesMinor += adj.amountMinor;
      } else {
        approvedSalaryOffsetDeductionsMinor += adj.amountMinor;
        if (adj.status === EmployeeAdjustmentStatusEnum.APPROVED) {
          unpaidSalaryOffsetDeductionsMinor += adj.amountMinor;
        }
      }
    }
  }

  const totalBasePaidMinor = payments.reduce(
    (s, p) => s + (p.baseSalaryComponentMinor ?? 0),
    0,
  );
  const totalBonusesPaidMinor = payments.reduce(
    (s, p) => s + (p.bonusesComponentMinor ?? 0),
    0,
  );
  const totalDeductionsOffsetMinor = payments.reduce(
    (s, p) => s + (p.deductionsOffsetMinor ?? 0),
    0,
  );
  const totalCashPaidMinor = payments.reduce(
    (s, p) => s + (p.netPaidMinor ?? 0),
    0,
  );

  // Outstanding liability from approved unpaid adjustments (never negative liability)
  const outstandingApprovedNetMinor =
    unpaidApprovedBonusesMinor - unpaidSalaryOffsetDeductionsMinor;

  return {
    currentBaseSalaryMinor: salaryProfile?.baseSalaryMinor ?? 0,
    salaryFrequency: salaryProfile?.salaryFrequency ?? "monthly",
    approvedBonusesMinor,
    unpaidApprovedBonusesMinor,
    approvedSalaryOffsetDeductionsMinor,
    unpaidSalaryOffsetDeductionsMinor,
    approvedCashRecoveriesMinor,
    pendingApprovalsCount,
    totalBasePaidMinor,
    totalBonusesPaidMinor,
    totalDeductionsOffsetMinor,
    totalCashPaidMinor,
    outstandingApprovedNetMinor,
  };
};

/**
 * Pure payroll payout calculator enforcing Policy 3 (no double-counting):
 * - Approved bonuses are ALREADY recognized in ExpenseModel upon approval.
 * - Only `baseSalaryComponentMinor` generates a new salary expense at payout!
 * - `salary_offset` deductions reduce cash payout without creating a negative cash expense.
 */
export const computePayrollPayoutBreakdown = ({
  baseSalaryComponentMinor = 0,
  selectedAdjustments = [],
}) => {
  const base = Math.max(0, Math.trunc(baseSalaryComponentMinor || 0));
  let bonusesComponentMinor = 0;
  let deductionsOffsetMinor = 0;

  for (const adj of selectedAdjustments) {
    if (adj.status !== EmployeeAdjustmentStatusEnum.APPROVED) {
      throw BadRequestException({
        message: "Only approved unpaid adjustments can be included in a payroll payout",
      });
    }
    if (adj.type === EmployeeAdjustmentTypeEnum.BONUS) {
      bonusesComponentMinor += adj.amountMinor;
    } else if (
      adj.type === EmployeeAdjustmentTypeEnum.DEDUCTION &&
      adj.deductionTreatment !== DeductionTreatmentEnum.CASH_RECOVERY
    ) {
      deductionsOffsetMinor += adj.amountMinor;
    }
  }

  const grossBeforeOffsetMinor = base + bonusesComponentMinor;
  if (deductionsOffsetMinor > grossBeforeOffsetMinor) {
    throw BadRequestException({
      message:
        "Selected salary-offset deductions exceed base salary plus selected bonuses",
    });
  }

  const netPaidMinor = grossBeforeOffsetMinor - deductionsOffsetMinor;
  // Policy 3: Bonuses were already expensed upon Owner approval; only base salary is newly expensed now!
  const newSalaryExpenseMinor = base;

  return {
    baseSalaryComponentMinor: base,
    bonusesComponentMinor,
    deductionsOffsetMinor,
    netPaidMinor,
    newSalaryExpenseMinor,
  };
};

const ensurePayrollExpenseCategory = async (ownerId, session) => {
  const existing = await ExpenseCategoryModel.findOne({
    ownerId,
    $or: [
      { code: "salaries" },
      { name: /^salaries$/i },
      { nameAr: "الرواتب والأجور" },
    ],
  }).session(session);
  if (existing) return existing;

  const [created] = await ExpenseCategoryModel.create(
    [
      {
        ownerId,
        code: "salaries",
        name: "Salaries",
        nameAr: "الرواتب والأجور",
        isDefault: true,
        isActive: true,
      },
    ],
    { session },
  );
  return created;
};

const resolvePrimaryBranchId = async (ownerId, requestedBranchId, session) => {
  if (requestedBranchId) {
    const branch = await PharmacyModel.findOne({
      _id: requestedBranchId,
      ownerId,
    })
      .select("_id")
      .session(session)
      .lean();
    if (!branch) {
      throw NotFoundException({ message: "Branch not found in this pharmacy" });
    }
    return branch._id;
  }
  const firstBranch = await PharmacyModel.findOne({ ownerId })
    .sort({ createdAt: 1 })
    .select("_id")
    .session(session)
    .lean();
  return firstBranch?._id ?? null;
};

const assertTenantStaffMember = async (ownerId, employeeId, session = null) => {
  const q = UserModel.findOne({
    _id: employeeId,
    ownerId,
    role: { $in: BRANCH_SCOPED_ROLES },
  }).select("_id fullName email phone status");
  if (session) q.session(session);
  const emp = await q.lean();
  if (!emp) {
    throw NotFoundException({ message: "Staff employee not found in this pharmacy" });
  }
  return emp;
};

export const listEmployeePayrollOverview = async (query, user) => {
  const staff = await UserModel.find({
    ownerId: user.ownerId,
    role: { $in: BRANCH_SCOPED_ROLES },
  })
    .select("_id fullName email phone status")
    .sort({ fullName: 1 })
    .lean();

  const staffIds = staff.map((s) => s._id);
  const [profiles, adjustments, payments] = await Promise.all([
    EmployeeSalaryProfileModel.find({
      ownerId: user.ownerId,
      employeeId: { $in: staffIds },
      isCurrent: true,
    }).lean(),
    EmployeeAdjustmentModel.find({
      ownerId: user.ownerId,
      employeeId: { $in: staffIds },
    })
      .select("employeeId type deductionTreatment amountMinor status")
      .lean(),
    EmployeePayrollPaymentModel.find({
      ownerId: user.ownerId,
      employeeId: { $in: staffIds },
    })
      .select(
        "employeeId baseSalaryComponentMinor bonusesComponentMinor deductionsOffsetMinor netPaidMinor paidAt",
      )
      .lean(),
  ]);

  const profileMap = new Map(profiles.map((p) => [String(p.employeeId), p]));
  const adjMap = new Map();
  for (const a of adjustments) {
    const k = String(a.employeeId);
    if (!adjMap.has(k)) adjMap.set(k, []);
    adjMap.get(k).push(a);
  }
  const payMap = new Map();
  for (const p of payments) {
    const k = String(p.employeeId);
    if (!payMap.has(k)) payMap.set(k, []);
    payMap.get(k).push(p);
  }

  return staff.map((emp) => {
    const id = String(emp._id);
    const salaryProfile = profileMap.get(id) ?? null;
    const summary = computeEmployeeCompensationSummary({
      salaryProfile,
      adjustments: adjMap.get(id) ?? [],
      payments: payMap.get(id) ?? [],
    });
    return {
      employee: emp,
      salaryProfile,
      summary,
    };
  });
};

export const upsertEmployeeSalary = async (employeeId, input, user, ip) => {
  const emp = await assertTenantStaffMember(user.ownerId, employeeId);
  const effectiveFrom = input.effectiveFrom
    ? new Date(input.effectiveFrom)
    : new Date();

  const created = await runInTransaction(async (session) => {
    await EmployeeSalaryProfileModel.updateMany(
      { ownerId: user.ownerId, employeeId: emp._id, isCurrent: true },
      { $set: { isCurrent: false, effectiveTo: effectiveFrom } },
      { session },
    );

    const [profile] = await EmployeeSalaryProfileModel.create(
      [
        {
          ownerId: user.ownerId,
          employeeId: emp._id,
          baseSalaryMinor: input.baseSalaryMinor,
          salaryFrequency: input.salaryFrequency,
          effectiveFrom,
          effectiveTo: null,
          isCurrent: true,
          notes: input.notes?.trim() || null,
          createdBy: user._id,
        },
      ],
      { session },
    );

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      action: ActivityActionEnum.EMPLOYEE_SALARY_UPDATED,
      entityType: "employee_salary_profile",
      entityId: profile._id,
      newValues: {
        employeeId: emp._id,
        employeeName: emp.fullName,
        baseSalaryMinor: profile.baseSalaryMinor,
        salaryFrequency: profile.salaryFrequency,
        effectiveFrom,
      },
      ip,
      session,
    });

    return profile.toObject();
  });

  return created;
};

export const getEmployeeFinancialStatement = async (employeeId, query, user) => {
  const emp = await assertTenantStaffMember(user.ownerId, employeeId);
  const fromDate = query.from ? combineDateTime(query.from) : null;
  const toDate = query.to ? combineDateTime(query.to, "23:59") : null;

  const adjFilter = { ownerId: user.ownerId, employeeId: emp._id };
  const payFilter = { ownerId: user.ownerId, employeeId: emp._id };
  if (fromDate || toDate) {
    adjFilter.effectiveDate = {};
    payFilter.paidAt = {};
    if (fromDate) {
      adjFilter.effectiveDate.$gte = fromDate;
      payFilter.paidAt.$gte = fromDate;
    }
    if (toDate) {
      adjFilter.effectiveDate.$lte = toDate;
      payFilter.paidAt.$lte = toDate;
    }
  }

  const [salaryHistory, adjustments, payments] = await Promise.all([
    EmployeeSalaryProfileModel.find({
      ownerId: user.ownerId,
      employeeId: emp._id,
    })
      .sort({ effectiveFrom: -1, createdAt: -1 })
      .lean(),
    EmployeeAdjustmentModel.find(adjFilter)
      .sort({ effectiveDate: -1, createdAt: -1 })
      .populate("requestedBy", "fullName")
      .populate("decidedBy", "fullName")
      .lean(),
    EmployeePayrollPaymentModel.find(payFilter)
      .sort({ paidAt: -1 })
      .populate("branchId", "name")
      .populate("recordedBy", "fullName")
      .lean(),
  ]);

  const currentSalary = salaryHistory.find((s) => s.isCurrent) ?? null;
  const summary = computeEmployeeCompensationSummary({
    salaryProfile: currentSalary,
    adjustments,
    payments,
  });

  return {
    employee: emp,
    currentSalary,
    salaryHistory,
    adjustments,
    payments,
    summary,
  };
};

export const listEmployeeAdjustments = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "effectiveDate", "amountMinor", "status"],
    defaultSort: "createdAt:desc",
  });
  const filter = { ownerId: user.ownerId };
  if (query.employeeId) filter.employeeId = toObjectId(query.employeeId);
  if (query.type) filter.type = query.type;
  if (query.status) filter.status = query.status;
  if (query.from || query.to) {
    filter.effectiveDate = {};
    if (query.from) filter.effectiveDate.$gte = combineDateTime(query.from);
    if (query.to) filter.effectiveDate.$lte = combineDateTime(query.to, "23:59");
  }

  const [rows, total] = await Promise.all([
    EmployeeAdjustmentModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("employeeId", "fullName email phone")
      .populate("branchId", "name")
      .populate("requestedBy", "fullName")
      .populate("decidedBy", "fullName")
      .lean(),
    EmployeeAdjustmentModel.countDocuments(filter),
  ]);

  return { count: rows.length, data: rows, meta: buildMeta({ ...p, total }) };
};

export const createEmployeeAdjustment = async (input, user, ip) => {
  if (input.idempotencyKey) {
    const existing = await EmployeeAdjustmentModel.findOne({
      requestedBy: user._id,
      idempotencyKey: input.idempotencyKey,
    }).lean();
    if (existing) return { adjustment: existing, duplicate: true };
  }

  const emp = await assertTenantStaffMember(user.ownerId, input.employeeId);
  if (input.branchId) {
    const branchOk = await PharmacyModel.exists({
      _id: input.branchId,
      ownerId: user.ownerId,
    });
    if (!branchOk) {
      throw NotFoundException({ message: "Branch not found" });
    }
  }
  const treatment =
    input.type === EmployeeAdjustmentTypeEnum.DEDUCTION
      ? input.deductionTreatment ?? DeductionTreatmentEnum.SALARY_OFFSET
      : null;

  const [created] = await EmployeeAdjustmentModel.create([
    {
      ownerId: user.ownerId,
      employeeId: emp._id,
      branchId: input.branchId ?? null,
      type: input.type,
      deductionTreatment: treatment,
      amountMinor: input.amountMinor,
      reason: input.reason.trim(),
      effectiveDate: input.effectiveDate
        ? new Date(input.effectiveDate)
        : new Date(),
      status: EmployeeAdjustmentStatusEnum.PENDING_APPROVAL,
      requestedBy: user._id,
      idempotencyKey: input.idempotencyKey || null,
    },
  ]);

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: input.branchId ?? null,
    action: ActivityActionEnum.EMPLOYEE_ADJUSTMENT_CREATED,
    entityType: "employee_adjustment",
    entityId: created._id,
    newValues: {
      employeeId: emp._id,
      employeeName: emp.fullName,
      type: created.type,
      deductionTreatment: created.deductionTreatment,
      amountMinor: created.amountMinor,
    },
    reason: created.reason,
    ip,
  });

  const populated = await EmployeeAdjustmentModel.findById(created._id)
    .populate("employeeId", "fullName email phone")
    .populate("requestedBy", "fullName")
    .lean();
  return { adjustment: populated, duplicate: false };
};

export const approveEmployeeAdjustment = async (
  adjustmentId,
  input,
  user,
  ip,
) => {
  const now = new Date();
  let employeeNotify = null;

  const updated = await runInTransaction(async (session) => {
    const adj = await EmployeeAdjustmentModel.findOneAndUpdate(
      {
        _id: adjustmentId,
        ownerId: user.ownerId,
        status: EmployeeAdjustmentStatusEnum.PENDING_APPROVAL,
      },
      {
        $set: {
          status: EmployeeAdjustmentStatusEnum.APPROVED,
          decidedBy: user._id,
          decidedAt: now,
          decisionReason: input.decisionReason?.trim() || null,
        },
      },
      { new: true, session },
    );

    if (!adj) {
      throw ConflictException({
        message: "Adjustment not found or already decided",
      });
    }

    if (String(adj.employeeId) === String(user._id)) {
      throw ForbiddenException({
        message: "Self-approval of employee financial adjustments is prohibited",
      });
    }

    const emp = await assertTenantStaffMember(
      user.ownerId,
      adj.employeeId,
      session,
    );
    const branchId = await resolvePrimaryBranchId(
      user.ownerId,
      input.branchId ?? adj.branchId,
      session,
    );

    // Policy 3: Approved bonuses recognize immediately in ExpenseModel (employee_compensation)
    if (adj.type === EmployeeAdjustmentTypeEnum.BONUS) {
      if (!branchId) {
        throw BadRequestException({
          message: "At least one pharmacy branch is required to record bonus expense",
        });
      }
      const category = await ensurePayrollExpenseCategory(user.ownerId, session);
      const [exp] = await ExpenseModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId,
            categoryId: category._id,
            expenseGroup: ExpenseGroupEnum.EMPLOYEE_COMPENSATION,
            sourceType: ExpenseSourceTypeEnum.EMPLOYEE_BONUS,
            sourceId: adj._id,
            amountMinor: adj.amountMinor,
            paymentMethod: PaymentMethodEnum.CASH,
            description: `Approved employee bonus for ${emp.fullName}: ${adj.reason}`,
            expenseDate: adj.effectiveDate || now,
            paidFromDrawer: false,
            status: "active",
            createdBy: user._id,
          },
        ],
        { session },
      );
      adj.linkedExpenseId = exp._id;
      await adj.save({ session });
    } else if (
      adj.type === EmployeeAdjustmentTypeEnum.DEDUCTION &&
      adj.deductionTreatment === DeductionTreatmentEnum.CASH_RECOVERY &&
      input.collectCashNow
    ) {
      if (!branchId) {
        throw BadRequestException({
          message: "Branch is required to record cash recovery",
        });
      }
      const openShift = await ShiftModel.findOne({
        ownerId: user.ownerId,
        branchId,
        status: ShiftStatusEnum.OPEN,
      }).session(session);
      if (!openShift) {
        throw BadRequestException({
          message:
            "An active open shift is required on this branch to collect cash recovery",
        });
      }
      await ShiftModel.updateOne(
        { _id: openShift._id },
        { $inc: { cashCollectionsTotalMinor: adj.amountMinor } },
        { session },
      );
      await CashTransactionModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId,
            shiftId: openShift._id,
            type: CashTransactionTypeEnum.EMPLOYEE_RECOVERY,
            direction: CashDirectionEnum.IN,
            paymentMethod: PaymentMethodEnum.CASH,
            amountMinor: adj.amountMinor,
            referenceType: "employee_adjustment",
            referenceId: adj._id,
            description: `Cash recovery from ${emp.fullName}: ${adj.reason}`,
            performedBy: user._id,
          },
        ],
        { session },
      );
      adj.status = EmployeeAdjustmentStatusEnum.PAID;
      await adj.save({ session });
    }

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId,
      action: ActivityActionEnum.EMPLOYEE_ADJUSTMENT_APPROVED,
      entityType: "employee_adjustment",
      entityId: adj._id,
      newValues: {
        employeeId: emp._id,
        type: adj.type,
        amountMinor: adj.amountMinor,
        linkedExpenseId: adj.linkedExpenseId,
      },
      reason: input.decisionReason || adj.reason,
      ip,
      session,
    });

    employeeNotify = {
      ownerId: user.ownerId,
      userId: emp._id,
      branchId,
      type: NotificationTypeEnum.EMPLOYEE_ADJUSTMENT_DECIDED,
      preferenceKey: "payrollApprovalAlerts",
      title: `${adj.type === "bonus" ? "Bonus" : "Deduction"} Approved`,
      titleAr: `تم اعتماد ${adj.type === "bonus" ? "مكافأة" : "خصم"}`,
      message: `Your ${adj.type} of ${formatMinor(adj.amountMinor)} was approved by the pharmacy owner.`,
      messageAr: `تم اعتماد ${adj.type === "bonus" ? "مكافأة" : "خصم"} بقيمة ${formatMinor(adj.amountMinor)} من قبل مالك الصيدلية.`,
      severity: "info",
      entityType: "employee_adjustment",
      entityId: adj._id,
    };

    return adj.toObject();
  });

  if (employeeNotify) {
    await notifyUser(employeeNotify).catch(() => {});
  }

  return updated;
};

export const rejectEmployeeAdjustment = async (
  adjustmentId,
  { reason },
  user,
  ip,
) => {
  const adj = await EmployeeAdjustmentModel.findOneAndUpdate(
    {
      _id: adjustmentId,
      ownerId: user.ownerId,
      status: EmployeeAdjustmentStatusEnum.PENDING_APPROVAL,
    },
    {
      $set: {
        status: EmployeeAdjustmentStatusEnum.REJECTED,
        decidedBy: user._id,
        decidedAt: new Date(),
        decisionReason: reason.trim(),
      },
    },
    { new: true },
  ).lean();

  if (!adj) {
    throw ConflictException({
      message: "Adjustment not found or already decided",
    });
  }

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: adj.branchId ?? null,
    action: ActivityActionEnum.EMPLOYEE_ADJUSTMENT_REJECTED,
    entityType: "employee_adjustment",
    entityId: adj._id,
    newValues: { status: EmployeeAdjustmentStatusEnum.REJECTED },
    reason: reason.trim(),
    ip,
  });

  return adj;
};

export const reverseEmployeeAdjustment = async (
  adjustmentId,
  { reason },
  user,
  ip,
) => {
  const now = new Date();
  return runInTransaction(async (session) => {
    const adj = await EmployeeAdjustmentModel.findOneAndUpdate(
      {
        _id: adjustmentId,
        ownerId: user.ownerId,
        status: EmployeeAdjustmentStatusEnum.APPROVED,
        linkedPayrollPaymentId: null,
      },
      {
        $set: {
          status: EmployeeAdjustmentStatusEnum.REVERSED,
          reversedBy: user._id,
          reversedAt: now,
          reverseReason: reason.trim(),
        },
      },
      { new: true, session },
    );

    if (!adj) {
      throw ConflictException({
        message: "Only approved unpaid adjustments can be reversed",
      });
    }

    if (adj.linkedExpenseId) {
      await ExpenseModel.updateOne(
        { _id: adj.linkedExpenseId, ownerId: user.ownerId },
        {
          $set: {
            status: "voided",
            voidedBy: user._id,
            voidedAt: now,
            voidReason: `Adjustment reversed: ${reason.trim()}`,
          },
        },
        { session },
      );
    }

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: adj.branchId ?? null,
      action: ActivityActionEnum.EMPLOYEE_ADJUSTMENT_REVERSED,
      entityType: "employee_adjustment",
      entityId: adj._id,
      newValues: {
        status: EmployeeAdjustmentStatusEnum.REVERSED,
        voidedExpenseId: adj.linkedExpenseId,
      },
      reason: reason.trim(),
      ip,
      session,
    });

    return adj.toObject();
  });
};

export const recordEmployeePayrollPayment = async (
  employeeId,
  input,
  user,
  ip,
) => {
  if (input.idempotencyKey) {
    const existing = await EmployeePayrollPaymentModel.findOne({
      recordedBy: user._id,
      idempotencyKey: input.idempotencyKey,
    }).lean();
    if (existing) return { payment: existing, duplicate: true };
  }

  const emp = await assertTenantStaffMember(user.ownerId, employeeId);
  if (input.paidFromDrawer && !input.branchId) {
    throw BadRequestException({
      message: "branchId is required when paying employee salary from cash drawer",
    });
  }
  if (input.paidFromDrawer && input.paymentMethod !== PaymentMethodEnum.CASH) {
    throw BadRequestException({
      message: "Drawer payouts must use cash payment method",
    });
  }

  const seq = await nextSequence(`emp_pay_${user.ownerId}`);
  const paymentNumber = `PAY-${String(seq).padStart(6, "0")}`;
  const paidAt = input.paidAt ? new Date(input.paidAt) : new Date();

  const payment = await runInTransaction(async (session) => {
    const selectedAdj = input.adjustmentIds?.length
      ? await EmployeeAdjustmentModel.find({
          _id: { $in: input.adjustmentIds.map(toObjectId) },
          ownerId: user.ownerId,
          employeeId: emp._id,
          status: EmployeeAdjustmentStatusEnum.APPROVED,
          linkedPayrollPaymentId: null,
        }).session(session)
      : [];

    if (
      input.adjustmentIds?.length &&
      selectedAdj.length !== input.adjustmentIds.length
    ) {
      throw ConflictException({
        message:
          "One or more selected adjustments are no longer approved or already paid",
      });
    }

    const breakdown = computePayrollPayoutBreakdown({
      baseSalaryComponentMinor: input.baseSalaryComponentMinor,
      selectedAdjustments: selectedAdj,
    });

    if (
      breakdown.baseSalaryComponentMinor === 0 &&
      selectedAdj.length === 0
    ) {
      throw BadRequestException({
        message: "Enter a base salary amount or select approved adjustments to settle",
      });
    }

    const branchId = await resolvePrimaryBranchId(
      user.ownerId,
      input.branchId,
      session,
    );
    let shiftId = null;

    if (input.paidFromDrawer && breakdown.netPaidMinor > 0) {
      const shift = await ShiftModel.findOne({
        ownerId: user.ownerId,
        branchId,
        status: ShiftStatusEnum.OPEN,
      }).session(session);
      if (!shift) {
        throw BadRequestException({
          message:
            "An open shift on this branch is required to disburse payroll from the cash drawer",
        });
      }
      shiftId = shift._id;

      await ShiftModel.updateOne(
        { _id: shift._id },
        { $inc: { cashWithdrawalsTotalMinor: breakdown.netPaidMinor } },
        { session },
      );

      await CashTransactionModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId,
            shiftId: shift._id,
            type: CashTransactionTypeEnum.EMPLOYEE_PAYROLL,
            direction: CashDirectionEnum.OUT,
            paymentMethod: PaymentMethodEnum.CASH,
            amountMinor: breakdown.netPaidMinor,
            referenceType: "employee_payroll_payment",
            description: `Payroll ${paymentNumber} for ${emp.fullName}`,
            performedBy: user._id,
          },
        ],
        { session },
      );
    }

    const [created] = await EmployeePayrollPaymentModel.create(
      [
        {
          ownerId: user.ownerId,
          employeeId: emp._id,
          branchId,
          shiftId,
          paymentNumber,
          periodLabel: input.periodLabel?.trim() || null,
          baseSalaryComponentMinor: breakdown.baseSalaryComponentMinor,
          bonusesComponentMinor: breakdown.bonusesComponentMinor,
          deductionsOffsetMinor: breakdown.deductionsOffsetMinor,
          netPaidMinor: breakdown.netPaidMinor,
          paymentMethod: input.paymentMethod ?? PaymentMethodEnum.CASH,
          paidFromDrawer: Boolean(input.paidFromDrawer),
          referenceNumber: input.referenceNumber?.trim() || null,
          notes: input.notes?.trim() || null,
          linkedAdjustmentIds: selectedAdj.map((a) => a._id),
          paidAt,
          recordedBy: user._id,
          idempotencyKey: input.idempotencyKey || null,
        },
      ],
      { session },
    );

    // Policy 3: Recognize base salary expense ONLY (bonuses were already expensed upon approval!)
    if (breakdown.newSalaryExpenseMinor > 0 && branchId) {
      const category = await ensurePayrollExpenseCategory(user.ownerId, session);
      await ExpenseModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId,
            categoryId: category._id,
            expenseGroup: ExpenseGroupEnum.EMPLOYEE_COMPENSATION,
            sourceType: ExpenseSourceTypeEnum.EMPLOYEE_SALARY,
            sourceId: created._id,
            amountMinor: breakdown.newSalaryExpenseMinor,
            paymentMethod: input.paymentMethod ?? PaymentMethodEnum.CASH,
            description: `Salary payout ${paymentNumber} for ${emp.fullName}${input.periodLabel ? ` (${input.periodLabel})` : ""}`,
            expenseDate: paidAt,
            paidFromDrawer: Boolean(input.paidFromDrawer),
            shiftId,
            status: "active",
            createdBy: user._id,
          },
        ],
        { session },
      );
    }

    if (selectedAdj.length) {
      await EmployeeAdjustmentModel.updateMany(
        { _id: { $in: selectedAdj.map((a) => a._id) } },
        {
          $set: {
            status: EmployeeAdjustmentStatusEnum.PAID,
            linkedPayrollPaymentId: created._id,
          },
        },
        { session },
      );
    }

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId,
      action: ActivityActionEnum.EMPLOYEE_PAYROLL_PAID,
      entityType: "employee_payroll_payment",
      entityId: created._id,
      newValues: {
        paymentNumber,
        employeeId: emp._id,
        employeeName: emp.fullName,
        ...breakdown,
      },
      ip,
      session,
    });

    return created.toObject();
  });

  return { payment, duplicate: false };
};
