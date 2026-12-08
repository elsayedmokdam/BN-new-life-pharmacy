import {
  ActivityActionEnum,
  CashDirectionEnum,
  CashTransactionTypeEnum,
  FileCategoryEnum,
  PaymentMethodEnum,
  PurchaseReturnStatusEnum,
  PurchaseStatusEnum,
  ShiftStatusEnum,
  SupplierLedgerTypeEnum,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { runInTransaction } from "../../common/services/db.transaction.js";
import {
  buildMeta,
  combineDateTime,
  parsePagination,
  toObjectId,
} from "../../common/utils/index.js";
import {
  CashTransactionModel,
  nextSequence,
  PurchaseInvoiceModel,
  PurchaseReturnModel,
  ShiftModel,
  SupplierCreditModel,
  SupplierLedgerModel,
  SupplierModel,
  SupplierPaymentModel,
} from "../../DB/models/index.js";
import {
  allowedBranchFilter,
  assertBranchAccess,
} from "../../middleware/authorization.middleware.js";
import { savePrivateFile } from "../../middleware/uploadFiles.middleware.js";

/**
 * Pure supplier ledger KPI summary calculator (no double-counting!).
 * Positive `outstandingPayableMinor` = pharmacy owes supplier.
 * Negative `outstandingPayableMinor` = supplier owes pharmacy (net credit).
 */
export const computeSupplierLedgerSummary = (entries = []) => {
  let totalPurchasesMinor = 0;
  let totalCancelledMinor = 0;
  let totalReturnsMinor = 0;
  let totalCreditsMinor = 0;
  let totalPaidMinor = 0;
  let totalReversedPaymentsMinor = 0;

  for (const e of entries) {
    const amt = Math.abs(Math.trunc(e.deltaMinor || 0));
    switch (e.type) {
      case SupplierLedgerTypeEnum.PURCHASE_APPROVED:
        totalPurchasesMinor += amt;
        break;
      case SupplierLedgerTypeEnum.PURCHASE_CANCELLED:
        totalCancelledMinor += amt;
        break;
      case SupplierLedgerTypeEnum.PURCHASE_RETURN_APPROVED:
        totalReturnsMinor += amt;
        break;
      case SupplierLedgerTypeEnum.CREDIT_ADJUSTMENT:
        totalCreditsMinor += amt;
        break;
      case SupplierLedgerTypeEnum.SUPPLIER_PAYMENT:
        totalPaidMinor += amt;
        break;
      case SupplierLedgerTypeEnum.SUPPLIER_PAYMENT_REVERSAL:
        totalReversedPaymentsMinor += amt;
        break;
      default:
        break;
    }
  }

  const netPurchasesMinor = totalPurchasesMinor - totalCancelledMinor;
  const netPaidMinor = totalPaidMinor - totalReversedPaymentsMinor;
  const outstandingPayableMinor = entries.reduce(
    (sum, e) => sum + Math.trunc(e.deltaMinor || 0),
    0,
  );

  return {
    totalPurchasesMinor: netPurchasesMinor,
    grossPurchasesMinor: totalPurchasesMinor,
    totalCancelledMinor,
    totalReturnsMinor,
    totalCreditsMinor,
    totalPaidMinor: netPaidMinor,
    outstandingPayableMinor,
  };
};

/**
 * Pure chronological running-balance computation from an opening balance.
 */
export const computeRunningLedgerBalances = (
  entries = [],
  openingBalanceMinor = 0,
) => {
  let running = Math.trunc(openingBalanceMinor || 0);
  const rows = entries.map((e) => {
    running += Math.trunc(e.deltaMinor || 0);
    return {
      ...e,
      debitMinor: e.deltaMinor > 0 ? e.deltaMinor : 0,
      creditMinor: e.deltaMinor < 0 ? Math.abs(e.deltaMinor) : 0,
      runningBalanceMinor: running,
    };
  });
  return {
    openingBalanceMinor: Math.trunc(openingBalanceMinor || 0),
    closingBalanceMinor: running,
    rows,
  };
};

const isDuplicateKeyOnlyError = (err) => {
  if (!err) return false;
  if (Array.isArray(err.writeErrors) && err.writeErrors.length > 0) {
    return err.writeErrors.every(
      (we) => (we?.code ?? we?.err?.code) === 11000,
    );
  }
  return err.code === 11000;
};

const ledgerKeyOf = (sourceType, sourceId, type) =>
  `${sourceType}:${String(sourceId)}:${type}`;

/**
 * Idempotently appends a single immutable entry into `SupplierLedgerModel`
 * using append-only read-before-insert (never mutation/upsert queries).
 *
 * Inside a MongoDB transaction (`session` present), duplicate-key errors abort
 * the server-side transaction, so we NEVER swallow a 11000 error and continue
 * using the same session.
 */
export const appendSupplierLedgerEntry = async ({
  session = null,
  ownerId,
  branchId = null,
  supplierId,
  type,
  deltaMinor,
  sourceType,
  sourceId,
  referenceNumber = null,
  paymentMethod = null,
  receiptFileId = null,
  description = null,
  occurredAt = new Date(),
  performedBy = null,
}) => {
  if (!deltaMinor) return null;

  const key = { ownerId, sourceType, sourceId, type };
  const existingQuery = SupplierLedgerModel.findOne(key);
  if (session) existingQuery.session(session);
  const existing = await existingQuery;
  if (existing) return existing;

  const doc = {
    ownerId,
    branchId,
    supplierId,
    type,
    deltaMinor,
    sourceType,
    sourceId,
    referenceNumber,
    paymentMethod,
    receiptFileId,
    description,
    occurredAt,
    performedBy,
  };

  try {
    const [created] = await SupplierLedgerModel.create(
      [doc],
      session ? { session } : {},
    );
    return created;
  } catch (err) {
    if (!session && err?.code === 11000) {
      return SupplierLedgerModel.findOne(key);
    }
    throw err;
  }
};

/**
 * Idempotent append-only backfill of pre-existing approved purchases, approved
 * purchase returns, and standalone supplier credits (NEVER double-counts
 * purchase returns that have a linked SupplierCredit, and NEVER issues update/upsert
 * mutations against the immutable `supplier_ledger` collection).
 */
export const backfillSupplierLedgerForSupplier = async (
  ownerId,
  supplierId,
) => {
  const [purchases, returns, standaloneCredits, existingEntries] =
    await Promise.all([
      PurchaseInvoiceModel.find({
        ownerId,
        supplierId,
        status: PurchaseStatusEnum.APPROVED,
      })
        .select(
          "_id branchId invoiceNumber totalMinor approvedAt invoiceDate createdAt approvedBy",
        )
        .lean(),
      PurchaseReturnModel.find({
        ownerId,
        supplierId,
        status: PurchaseReturnStatusEnum.APPROVED,
      })
        .select(
          "_id branchId returnNumber totalAmountMinor approvedAt createdAt approvedBy reason",
        )
        .lean(),
      SupplierCreditModel.find({
        ownerId,
        supplierId,
        purchaseReturnId: null,
      })
        .select("_id branchId creditNumber amountMinor createdAt createdBy notes")
        .lean(),
      SupplierLedgerModel.find({
        ownerId,
        supplierId,
        sourceType: {
          $in: ["purchase_invoice", "purchase_return", "supplier_credit"],
        },
      })
        .select("sourceType sourceId type")
        .lean(),
    ]);

  const existingKeys = new Set(
    existingEntries.map((e) => ledgerKeyOf(e.sourceType, e.sourceId, e.type)),
  );
  const docsToInsert = [];
  const enqueueIfMissing = (doc) => {
    const k = ledgerKeyOf(doc.sourceType, doc.sourceId, doc.type);
    if (existingKeys.has(k)) return;
    existingKeys.add(k);
    docsToInsert.push(doc);
  };

  for (const p of purchases) {
    if (!p.totalMinor) continue;
    enqueueIfMissing({
      ownerId,
      branchId: p.branchId ?? null,
      supplierId,
      type: SupplierLedgerTypeEnum.PURCHASE_APPROVED,
      deltaMinor: p.totalMinor,
      sourceType: "purchase_invoice",
      sourceId: p._id,
      referenceNumber: p.invoiceNumber,
      description: `Purchase invoice ${p.invoiceNumber}`,
      occurredAt: p.approvedAt || p.invoiceDate || p.createdAt,
      performedBy: p.approvedBy ?? null,
    });
  }

  for (const r of returns) {
    if (!r.totalAmountMinor) continue;
    enqueueIfMissing({
      ownerId,
      branchId: r.branchId ?? null,
      supplierId,
      type: SupplierLedgerTypeEnum.PURCHASE_RETURN_APPROVED,
      deltaMinor: -r.totalAmountMinor,
      sourceType: "purchase_return",
      sourceId: r._id,
      referenceNumber: r.returnNumber,
      description: `Purchase return ${r.returnNumber}${r.reason ? `: ${r.reason}` : ""}`,
      occurredAt: r.approvedAt || r.createdAt,
      performedBy: r.approvedBy ?? null,
    });
  }

  for (const c of standaloneCredits) {
    if (!c.amountMinor) continue;
    enqueueIfMissing({
      ownerId,
      branchId: c.branchId ?? null,
      supplierId,
      type: SupplierLedgerTypeEnum.CREDIT_ADJUSTMENT,
      deltaMinor: -c.amountMinor,
      sourceType: "supplier_credit",
      sourceId: c._id,
      referenceNumber: c.creditNumber,
      description: c.notes || `Supplier credit ${c.creditNumber}`,
      occurredAt: c.createdAt,
      performedBy: c.createdBy ?? null,
    });
  }

  if (!docsToInsert.length) return;

  try {
    await SupplierLedgerModel.insertMany(docsToInsert, { ordered: false });
  } catch (err) {
    if (!isDuplicateKeyOnlyError(err)) {
      throw err;
    }
  }
};

export const getSupplierFinancialSummary = async (supplierId, query, user) => {
  const supplier = await SupplierModel.findOne({
    _id: supplierId,
    ownerId: user.ownerId,
  }).lean();
  if (!supplier) throw NotFoundException({ message: "Supplier not found" });

  await backfillSupplierLedgerForSupplier(user.ownerId, supplier._id);

  const filter = { ownerId: user.ownerId, supplierId: supplier._id };
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) {
    filter.branchId =
      typeof branchScope === "object" && Array.isArray(branchScope.$in)
        ? { $in: branchScope.$in.map(toObjectId) }
        : toObjectId(branchScope);
  }
  if (query.from || query.to) {
    filter.occurredAt = {};
    if (query.from) filter.occurredAt.$gte = combineDateTime(query.from);
    if (query.to) filter.occurredAt.$lte = combineDateTime(query.to, "23:59");
  }

  const entries = await SupplierLedgerModel.find(filter)
    .select("type deltaMinor")
    .lean();

  const summary = computeSupplierLedgerSummary(entries);
  return { supplier, summary };
};

export const getSupplierLedger = async (supplierId, query, user) => {
  const supplier = await SupplierModel.findOne({
    _id: supplierId,
    ownerId: user.ownerId,
  }).lean();
  if (!supplier) throw NotFoundException({ message: "Supplier not found" });

  await backfillSupplierLedgerForSupplier(user.ownerId, supplier._id);

  const baseFilter = { ownerId: user.ownerId, supplierId: supplier._id };
  const branchScope = allowedBranchFilter(user, query.branchId);
  const scopedBranchId = branchScope
    ? typeof branchScope === "object" && Array.isArray(branchScope.$in)
      ? { $in: branchScope.$in.map(toObjectId) }
      : toObjectId(branchScope)
    : null;
  if (scopedBranchId) baseFilter.branchId = scopedBranchId;

  const fromDate = query.from ? combineDateTime(query.from) : null;
  const toDate = query.to ? combineDateTime(query.to, "23:59") : null;

  let openingBalanceMinor = 0;
  if (fromDate) {
    const priorAgg = await SupplierLedgerModel.aggregate([
      { $match: { ...baseFilter, occurredAt: { $lt: fromDate } } },
      { $group: { _id: null, total: { $sum: "$deltaMinor" } } },
    ]);
    openingBalanceMinor = priorAgg[0]?.total ?? 0;
  }

  const periodFilter = { ...baseFilter };
  if (fromDate || toDate) {
    periodFilter.occurredAt = {};
    if (fromDate) periodFilter.occurredAt.$gte = fromDate;
    if (toDate) periodFilter.occurredAt.$lte = toDate;
  }
  if (query.type) periodFilter.type = query.type;

  const [allPeriodEntries, payments] = await Promise.all([
    SupplierLedgerModel.find(periodFilter)
      .sort({ occurredAt: 1, _id: 1 })
      .populate("branchId", "name")
      .populate("performedBy", "fullName")
      .lean(),
    SupplierPaymentModel.find({
      ownerId: user.ownerId,
      supplierId: supplier._id,
      ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
    })
      .sort({ paidAt: -1 })
      .limit(100)
      .populate("branchId", "name")
      .populate("recordedBy", "fullName")
      .populate("reversedBy", "fullName")
      .lean(),
  ]);

  const summary = computeSupplierLedgerSummary(allPeriodEntries);
  const running = computeRunningLedgerBalances(
    allPeriodEntries,
    openingBalanceMinor,
  );

  const p = parsePagination(query, {
    sortable: ["occurredAt"],
    defaultSort: "occurredAt:asc",
  });
  const total = running.rows.length;
  const pagedRows = running.rows.slice(p.skip, p.skip + p.limit);

  return {
    supplier,
    summary: {
      ...summary,
      openingBalanceMinor: running.openingBalanceMinor,
      closingBalanceMinor: running.closingBalanceMinor,
    },
    payments,
    count: pagedRows.length,
    data: pagedRows,
    allRows: running.rows,
    meta: buildMeta({ ...p, total }),
  };
};

export const recordSupplierPayment = async (
  supplierId,
  input,
  uploadedFile,
  user,
  ip,
) => {
  if (input.idempotencyKey) {
    const existing = await SupplierPaymentModel.findOne({
      recordedBy: user._id,
      idempotencyKey: input.idempotencyKey,
    }).lean();
    if (existing) return { payment: existing, duplicate: true };
  }

  const supplier = await SupplierModel.findOne({
    _id: supplierId,
    ownerId: user.ownerId,
  }).lean();
  if (!supplier) throw NotFoundException({ message: "Supplier not found" });

  if (input.branchId) {
    await assertBranchAccess(user, input.branchId, { requireActive: true });
  }
  if (input.paidFromDrawer && !input.branchId) {
    throw BadRequestException({
      message: "branchId is required when paying supplier from branch cash drawer",
    });
  }
  if (input.paidFromDrawer && input.paymentMethod !== PaymentMethodEnum.CASH) {
    throw BadRequestException({
      message: "Drawer payments must use cash payment method",
    });
  }

  const seq = await nextSequence(`sup_pay_${user.ownerId}`);
  const paymentNumber = `SPAY-${String(seq).padStart(6, "0")}`;
  const paidAt = input.paidAt ? new Date(input.paidAt) : new Date();

  const createdPayment = await runInTransaction(async (session) => {
    let shiftId = null;
    if (input.paidFromDrawer) {
      const shift = await ShiftModel.findOne({
        ownerId: user.ownerId,
        branchId: input.branchId,
        status: ShiftStatusEnum.OPEN,
      }).session(session);
      if (!shift) {
        throw BadRequestException({
          message:
            "An open shift on this branch is required to pay a supplier from the cash drawer",
        });
      }
      shiftId = shift._id;

      await ShiftModel.updateOne(
        { _id: shift._id },
        { $inc: { cashWithdrawalsTotalMinor: input.amountMinor } },
        { session },
      );

      await CashTransactionModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: input.branchId,
            shiftId: shift._id,
            type: CashTransactionTypeEnum.SUPPLIER_PAYMENT,
            direction: CashDirectionEnum.OUT,
            paymentMethod: PaymentMethodEnum.CASH,
            amountMinor: input.amountMinor,
            referenceType: "supplier_payment",
            description: `Supplier payment ${paymentNumber} to ${supplier.name}`,
            performedBy: user._id,
          },
        ],
        { session },
      );
    }

    let receiptFileId = null;
    if (uploadedFile) {
      const saved = await savePrivateFile({
        file: uploadedFile,
        category: FileCategoryEnum.SUPPLIER_PAYMENT_RECEIPT,
        subDir: "supplier-receipts",
        ownerId: user.ownerId,
        uploadedBy: user._id,
        session,
      });
      receiptFileId = saved._id;
    }

    const [payment] = await SupplierPaymentModel.create(
      [
        {
          ownerId: user.ownerId,
          supplierId: supplier._id,
          branchId: input.branchId ?? null,
          shiftId,
          paymentNumber,
          amountMinor: input.amountMinor,
          paymentMethod: input.paymentMethod ?? PaymentMethodEnum.CASH,
          referenceNumber: input.referenceNumber?.trim() || null,
          paidFromDrawer: Boolean(input.paidFromDrawer),
          receiptFileId,
          notes: input.notes?.trim() || null,
          paidAt,
          status: "active",
          recordedBy: user._id,
          idempotencyKey: input.idempotencyKey || null,
        },
      ],
      { session },
    );

    await appendSupplierLedgerEntry({
      session,
      ownerId: user.ownerId,
      branchId: input.branchId ?? null,
      supplierId: supplier._id,
      type: SupplierLedgerTypeEnum.SUPPLIER_PAYMENT,
      deltaMinor: -input.amountMinor,
      sourceType: "supplier_payment",
      sourceId: payment._id,
      referenceNumber: paymentNumber,
      paymentMethod: payment.paymentMethod,
      receiptFileId,
      description:
        input.notes?.trim() ||
        `Payment ${paymentNumber} (${payment.paymentMethod})`,
      occurredAt: paidAt,
      performedBy: user._id,
    });

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: input.branchId ?? null,
      action: ActivityActionEnum.SUPPLIER_PAYMENT_RECORDED,
      entityType: "supplier_payment",
      entityId: payment._id,
      newValues: {
        paymentNumber,
        supplierId: supplier._id,
        supplierName: supplier.name,
        amountMinor: input.amountMinor,
        paymentMethod: payment.paymentMethod,
        paidFromDrawer: Boolean(input.paidFromDrawer),
      },
      ip,
      session,
    });

    return payment.toObject();
  });

  return { payment: createdPayment, duplicate: false };
};

export const reverseSupplierPayment = async (
  supplierId,
  paymentId,
  { reason },
  user,
  ip,
) => {
  const now = new Date();
  const reversed = await runInTransaction(async (session) => {
    const payment = await SupplierPaymentModel.findOneAndUpdate(
      {
        _id: paymentId,
        ownerId: user.ownerId,
        supplierId,
        status: "active",
      },
      {
        $set: {
          status: "reversed",
          reversedAt: now,
          reversedBy: user._id,
          reverseReason: reason.trim(),
        },
      },
      { new: true, session },
    );
    if (!payment) {
      throw ConflictException({
        message: "Supplier payment not found or already reversed",
      });
    }

    await appendSupplierLedgerEntry({
      session,
      ownerId: user.ownerId,
      branchId: payment.branchId ?? null,
      supplierId: payment.supplierId,
      type: SupplierLedgerTypeEnum.SUPPLIER_PAYMENT_REVERSAL,
      deltaMinor: payment.amountMinor,
      sourceType: "supplier_payment",
      sourceId: payment._id,
      referenceNumber: `${payment.paymentNumber}-REV`,
      paymentMethod: payment.paymentMethod,
      description: `Reversal of ${payment.paymentNumber}: ${reason.trim()}`,
      occurredAt: now,
      performedBy: user._id,
    });

    if (payment.paidFromDrawer && payment.branchId) {
      const openShift = await ShiftModel.findOne({
        ownerId: user.ownerId,
        branchId: payment.branchId,
        status: ShiftStatusEnum.OPEN,
      }).session(session);
      if (openShift) {
        await ShiftModel.updateOne(
          { _id: openShift._id },
          { $inc: { cashDepositsTotalMinor: payment.amountMinor } },
          { session },
        );
        await CashTransactionModel.create(
          [
            {
              ownerId: user.ownerId,
              branchId: payment.branchId,
              shiftId: openShift._id,
              type: CashTransactionTypeEnum.DEPOSIT,
              direction: CashDirectionEnum.IN,
              paymentMethod: PaymentMethodEnum.CASH,
              amountMinor: payment.amountMinor,
              referenceType: "supplier_payment",
              referenceId: payment._id,
              description: `Reversal of drawer supplier payment ${payment.paymentNumber}: ${reason.trim()}`,
              performedBy: user._id,
            },
          ],
          { session },
        );
      }
    }

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: payment.branchId ?? null,
      action: ActivityActionEnum.SUPPLIER_PAYMENT_REVERSED,
      entityType: "supplier_payment",
      entityId: payment._id,
      newValues: {
        paymentNumber: payment.paymentNumber,
        amountMinor: payment.amountMinor,
      },
      reason: reason.trim(),
      ip,
      session,
    });

    return payment.toObject();
  });

  return reversed;
};
