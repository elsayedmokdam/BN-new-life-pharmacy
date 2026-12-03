import { DateTime } from "luxon";
import {
  ActivityActionEnum,
  CashTransactionTypeEnum,
  DailyClosingStatusEnum,
  DiscrepancyStatusEnum,
  NotificationTypeEnum,
  SalePaymentSummaryEnum,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { notifyOwner } from "../../common/services/notification.service.js";
import {
  buildMeta,
  parsePagination,
  toObjectId,
} from "../../common/utils/index.js";
import { BUSINESS_TIMEZONE } from "../../config.js";
import {
  CashTransactionModel,
  DailyClosingModel,
  nextSequence,
  SalePaymentModel,
  SalesInvoiceModel,
  ShiftModel,
} from "../../DB/models/index.js";
import {
  allowedBranchFilter,
  assertBranchAccess,
} from "../../middleware/authorization.middleware.js";
import { getTenantSettings } from "../settings/settings.service.js";
import { computeDailyClosingSummary } from "./dailyClosing.calc.js";

const resolveDayWindow = (dateStr, timezone = BUSINESS_TIMEZONE) => {
  const dt = dateStr
    ? DateTime.fromISO(dateStr, { zone: timezone })
    : DateTime.now().setZone(timezone);
  const start = dt.startOf("day").toJSDate();
  const end = dt.endOf("day").toJSDate();
  return {
    businessDate: dt.toISODate(),
    start,
    end,
  };
};

export const buildDailyClosingData = async (
  { branchId, date, openingCashMinor, actualCashMinor = 0 },
  user,
) => {
  const branch = await assertBranchAccess(user, branchId, {
    requireActive: false,
  });
  const settings = await getTenantSettings(user.ownerId);
  const { businessDate, start, end } = resolveDayWindow(
    date,
    settings.timezone || BUSINESS_TIMEZONE,
  );
  const branchOid = toObjectId(branchId);

  const [payments, invoices, cashTxs, firstShift, existingClosed] =
    await Promise.all([
      SalePaymentModel.find({
        ownerId: user.ownerId,
        branchId: branchOid,
        recordedAt: { $gte: start, $lte: end },
      })
        .select("kind paymentMethod amountMinor")
        .lean(),
      SalesInvoiceModel.find({
        ownerId: user.ownerId,
        branchId: branchOid,
        soldAt: { $gte: start, $lte: end },
      })
        .select(
          "totalMinor paymentMethod unpaidMinor creditAppliedMinor",
        )
        .lean(),
      CashTransactionModel.find({
        ownerId: user.ownerId,
        branchId: branchOid,
        createdAt: { $gte: start, $lte: end },
        type: {
          $in: [
            CashTransactionTypeEnum.EXPENSE,
            CashTransactionTypeEnum.DEPOSIT,
            CashTransactionTypeEnum.WITHDRAWAL,
          ],
        },
      })
        .select("type amountMinor")
        .lean(),
      ShiftModel.findOne({
        ownerId: user.ownerId,
        branchId: branchOid,
        openedAt: { $gte: start, $lte: end },
      })
        .sort({ openedAt: 1 })
        .select("openingCashMinor")
        .lean(),
      DailyClosingModel.findOne({
        ownerId: user.ownerId,
        branchId: branchOid,
        businessDate,
        status: DailyClosingStatusEnum.CLOSED,
      })
        .populate("closedBy", "fullName")
        .lean(),
    ]);

  let totalSalesInvoicedMinor = 0;
  let mixedSalesCount = 0;
  let mixedSalesTotalMinor = 0;
  let unpaidTransferredToCustomerMinor = 0;
  let customerCreditAppliedMinor = 0;

  for (const inv of invoices) {
    totalSalesInvoicedMinor += inv.totalMinor ?? 0;
    unpaidTransferredToCustomerMinor += inv.unpaidMinor ?? 0;
    customerCreditAppliedMinor += inv.creditAppliedMinor ?? 0;
    if (inv.paymentMethod === SalePaymentSummaryEnum.MIXED) {
      mixedSalesCount++;
      mixedSalesTotalMinor += inv.totalMinor ?? 0;
    }
  }

  let cashExpensesMinor = 0;
  let cashDepositsMinor = 0;
  let cashWithdrawalsMinor = 0;
  for (const tx of cashTxs) {
    if (tx.type === CashTransactionTypeEnum.EXPENSE)
      cashExpensesMinor += tx.amountMinor;
    else if (tx.type === CashTransactionTypeEnum.DEPOSIT)
      cashDepositsMinor += tx.amountMinor;
    else if (tx.type === CashTransactionTypeEnum.WITHDRAWAL)
      cashWithdrawalsMinor += tx.amountMinor;
  }

  const effectiveOpeningCash =
    openingCashMinor !== undefined
      ? openingCashMinor
      : (firstShift?.openingCashMinor ?? 0);

  const summary = computeDailyClosingSummary({
    openingCashMinor: effectiveOpeningCash,
    payments,
    totalSalesInvoicedMinor,
    mixedSalesCount,
    mixedSalesTotalMinor,
    unpaidTransferredToCustomerMinor,
    customerCreditAppliedMinor,
    cashExpensesMinor,
    cashDepositsMinor,
    cashWithdrawalsMinor,
    actualCashMinor,
  });

  return {
    branch: { _id: branch._id, name: branch.name },
    businessDate,
    existingClosed,
    summary,
  };
};

export const previewDailyClosing = async (query, user) =>
  buildDailyClosingData(query, user);

export const submitDailyClosing = async (input, user, ip) => {
  if (input.idempotencyKey) {
    const dup = await DailyClosingModel.findOne({
      closedBy: user._id,
      idempotencyKey: input.idempotencyKey,
    })
      .populate("branchId", "name")
      .populate("closedBy", "fullName")
      .lean();
    if (dup) return { closing: dup, duplicate: true };
  }

  const built = await buildDailyClosingData(
    {
      branchId: input.branchId,
      date: input.businessDate,
      openingCashMinor: input.openingCashMinor,
      actualCashMinor: input.actualCashMinor,
    },
    user,
  );

  if (built.existingClosed) {
    throw ConflictException({
      message: `Daily closing for ${built.businessDate} on this branch is already closed`,
    });
  }

  const seq = await nextSequence(`daily_closing:${user.ownerId}`);
  const year = built.businessDate.slice(0, 4);
  const closingNumber = `CLS-${year}-${String(seq).padStart(6, "0")}`;

  let closing;
  try {
    closing = await DailyClosingModel.create({
      ownerId: user.ownerId,
      branchId: input.branchId,
      closingNumber,
      businessDate: built.businessDate,
      status: DailyClosingStatusEnum.CLOSED,
      ...built.summary,
      notes: input.notes ?? null,
      closedBy: user._id,
      closedAt: new Date(),
      idempotencyKey: input.idempotencyKey ?? null,
    });
  } catch (e) {
    if (e?.code === 11000) {
      throw ConflictException({
        message: `Daily closing for ${built.businessDate} is already closed`,
      });
    }
    throw e;
  }

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: input.branchId,
    action: ActivityActionEnum.DAILY_CLOSING_COMPLETED,
    entityType: "daily_closing",
    entityId: closing._id,
    newValues: {
      closingNumber,
      businessDate: built.businessDate,
      expectedCashMinor: built.summary.expectedCashMinor,
      actualCashMinor: built.summary.actualCashMinor,
      differenceMinor: built.summary.differenceMinor,
      discrepancyStatus: built.summary.discrepancyStatus,
    },
    ip,
  });

  if (built.summary.discrepancyStatus !== DiscrepancyStatusEnum.BALANCED) {
    await notifyOwner({
      ownerId: user.ownerId,
      branchId: input.branchId,
      type: NotificationTypeEnum.CASH_DISCREPANCY,
      title: `Daily Closing Discrepancy (${built.branch.name})`,
      titleAr: `فرق إقفال يومي (${built.branch.name})`,
      message: `Closing ${closingNumber} (${built.businessDate}) recorded a ${built.summary.discrepancyStatus} of ${(Math.abs(built.summary.differenceMinor) / 100).toFixed(2)}.`,
      messageAr: `الإقفال اليومي ${closingNumber} (${built.businessDate}) سجل ${built.summary.discrepancyStatus === "surplus" ? "زيادة" : "عجز"} بمبلغ ${(Math.abs(built.summary.differenceMinor) / 100).toFixed(2)}.`,
      severity:
        built.summary.discrepancyStatus === DiscrepancyStatusEnum.SHORTAGE
          ? "critical"
          : "warning",
      entityType: "daily_closing",
      entityId: closing._id,
    });
  }

  const populated = await DailyClosingModel.findById(closing._id)
    .populate("branchId", "name")
    .populate("closedBy", "fullName")
    .lean();

  return { closing: populated, duplicate: false };
};

export const listDailyClosings = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["businessDate", "closedAt"],
    defaultSort: "businessDate:desc",
  });
  const filter = { ownerId: user.ownerId };
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) filter.branchId = branchScope;
  if (query.status) filter.status = query.status;
  if (query.from || query.to) {
    filter.businessDate = {};
    if (query.from) filter.businessDate.$gte = query.from;
    if (query.to) filter.businessDate.$lte = query.to;
  }

  const [rows, total] = await Promise.all([
    DailyClosingModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate("closedBy", "fullName")
      .populate("reopenedBy", "fullName")
      .lean(),
    DailyClosingModel.countDocuments(filter),
  ]);

  return { count: rows.length, data: rows, meta: buildMeta({ ...p, total }) };
};

export const getDailyClosing = async (id, user) => {
  const doc = await DailyClosingModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  })
    .populate("branchId", "name address phone")
    .populate("closedBy", "fullName")
    .populate("reopenedBy", "fullName")
    .lean();
  if (!doc) throw NotFoundException({ message: "Daily closing record not found" });
  await assertBranchAccess(user, doc.branchId._id ?? doc.branchId, {
    requireActive: false,
  });
  return doc;
};

export const reopenDailyClosing = async (id, { reason }, user, ip) => {
  const doc = await DailyClosingModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!doc) throw NotFoundException({ message: "Daily closing record not found" });
  await assertBranchAccess(user, doc.branchId, { requireActive: false });
  if (doc.status !== DailyClosingStatusEnum.CLOSED) {
    throw BadRequestException({ message: "Daily closing is already reopened" });
  }

  doc.status = DailyClosingStatusEnum.REOPENED;
  doc.reopenedBy = user._id;
  doc.reopenedAt = new Date();
  doc.reopenReason = reason;
  await doc.save();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: doc.branchId,
    action: ActivityActionEnum.DAILY_CLOSING_REOPENED,
    entityType: "daily_closing",
    entityId: doc._id,
    reason,
    newValues: { closingNumber: doc.closingNumber, businessDate: doc.businessDate },
    ip,
  });

  return getDailyClosing(doc._id, user);
};
