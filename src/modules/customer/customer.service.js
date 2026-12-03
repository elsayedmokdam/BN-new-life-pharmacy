import {
  ActivityActionEnum,
  CashDirectionEnum,
  CashTransactionTypeEnum,
  CustomerLedgerTypeEnum,
  CustomerTypeEnum,
  PaymentMethodEnum,
  ShiftStatusEnum,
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
  escapeRegex,
  parsePagination,
} from "../../common/utils/index.js";
import {
  CashTransactionModel,
  CustomerLedgerModel,
  CustomerModel,
  SalePaymentModel,
  SalesInvoiceModel,
  SalesReturnModel,
  ShiftModel,
} from "../../DB/models/index.js";
import {
  allowedBranchFilter,
  assertBranchAccess,
} from "../../middleware/authorization.middleware.js";
import { serializeSale } from "../sale/sale.serializer.js";
import { pickAvailableCustomerCode } from "./customerCode.util.js";
import { normalizePhoneNumber } from "./phone.util.js";

/** Allocates a unique random 3-digit customer code (100-999) with automatic 4-digit spillover when exhausted. */
export const allocateCustomerCodeForTenant = async (ownerId, session = null) => {
  const existing = await CustomerModel.find({
    ownerId,
    customerCode: { $type: "string" },
  })
    .select("customerCode")
    .session(session ?? null)
    .lean();
  const used = new Set(existing.map((c) => c.customerCode));
  return pickAvailableCustomerCode(used);
};

export const listCustomers = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "name", "phone", "customerCode", "balanceMinor"],
    defaultSort: "createdAt:desc",
    maxLimit: 100,
  });

  const filter = { ownerId: user.ownerId };
  if (query.status) filter.status = query.status;
  if (query.customerType) {
    if (query.customerType === CustomerTypeEnum.INDIVIDUAL) {
      filter.$and = [
        {
          $or: [
            { customerType: CustomerTypeEnum.INDIVIDUAL },
            { customerType: { $exists: false } },
            { customerType: null },
          ],
        },
      ];
    } else {
      filter.customerType = query.customerType;
    }
  }
  if (query.balanceFilter === "debt") filter.balanceMinor = { $lt: 0 };
  else if (query.balanceFilter === "credit") filter.balanceMinor = { $gt: 0 };
  else if (query.balanceFilter === "zero") filter.balanceMinor = 0;

  if (query.code) {
    filter.customerCode = query.code.trim();
  } else if (query.phone) {
    const norm = normalizePhoneNumber(query.phone);
    const rx = new RegExp(escapeRegex(query.phone.trim()), "i");
    filter.$or = [{ normalizedPhone: norm }, { phone: rx }];
  } else if (query.search) {
    const s = query.search.trim();
    const norm = normalizePhoneNumber(s);
    const rx = new RegExp(escapeRegex(s), "i");
    filter.$or = [
      { customerCode: rx },
      { phone: rx },
      ...(norm ? [{ normalizedPhone: new RegExp(escapeRegex(norm), "i") }] : []),
      { name: rx },
      { address: rx },
    ];
  }

  const [rows, total] = await Promise.all([
    CustomerModel.find(filter).sort(p.sort).skip(p.skip).limit(p.limit).lean(),
    CustomerModel.countDocuments(filter),
  ]);

  const normalizedRows = rows.map((r) => ({
    ...r,
    customerType: r.customerType || CustomerTypeEnum.INDIVIDUAL,
  }));

  return {
    count: normalizedRows.length,
    data: normalizedRows,
    meta: buildMeta({ ...p, total }),
  };
};

export const getCustomer = async (id, user) => {
  const doc = await CustomerModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  }).lean();
  if (!doc) throw NotFoundException({ message: "Customer not found" });
  return {
    ...doc,
    customerType: doc.customerType || CustomerTypeEnum.INDIVIDUAL,
  };
};

export const createCustomer = async (input, user, ip) => {
  const normalizedPhone = normalizePhoneNumber(input.phone);
  if (!normalizedPhone || normalizedPhone.length < 8) {
    throw BadRequestException({ message: "Enter a valid customer phone number" });
  }

  const dup = await CustomerModel.exists({
    ownerId: user.ownerId,
    normalizedPhone,
  });
  if (dup) {
    throw ConflictException({
      message: "A customer with this phone number already exists",
    });
  }

  let created = null;
  let lastErr = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const { code, tier } = await allocateCustomerCodeForTenant(user.ownerId);
    try {
      created = await CustomerModel.create({
        ownerId: user.ownerId,
        customerCode: code,
        codeTier: tier,
        balanceMinor: 0,
        phone: input.phone.trim(),
        normalizedPhone,
        name: input.name,
        customerType: input.customerType || CustomerTypeEnum.INDIVIDUAL,
        address: input.address,
        notes: input.notes,
        createdBy: user._id,
      });
      break;
    } catch (e) {
      if (e?.code === 11000 && e?.keyPattern?.customerCode) {
        lastErr = e;
        continue;
      }
      if (e?.code === 11000) {
        throw ConflictException({
          message: "A customer with this phone number already exists",
        });
      }
      throw e;
    }
  }
  if (!created) throw lastErr || new Error("Could not allocate customer code");

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    action: ActivityActionEnum.CUSTOMER_CREATED,
    entityType: "customer",
    entityId: created._id,
    newValues: {
      customerCode: created.customerCode,
      codeTier: created.codeTier,
      phone: created.phone,
      name: created.name,
      customerType: created.customerType,
    },
    ip,
  });

  return created.toObject();
};

export const updateCustomer = async (id, patch, user, ip) => {
  const doc = await CustomerModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!doc) throw NotFoundException({ message: "Customer not found" });

  const oldValues = {
    phone: doc.phone,
    name: doc.name,
    customerType: doc.customerType || CustomerTypeEnum.INDIVIDUAL,
    address: doc.address,
    status: doc.status,
  };

  if (patch.phone !== undefined) {
    const normalizedPhone = normalizePhoneNumber(patch.phone);
    if (!normalizedPhone || normalizedPhone.length < 8) {
      throw BadRequestException({ message: "Enter a valid customer phone number" });
    }
    if (normalizedPhone !== doc.normalizedPhone) {
      const dup = await CustomerModel.exists({
        _id: { $ne: doc._id },
        ownerId: user.ownerId,
        normalizedPhone,
      });
      if (dup) {
        throw ConflictException({
          message: "Another customer already uses this phone number",
        });
      }
      doc.normalizedPhone = normalizedPhone;
    }
    doc.phone = patch.phone.trim();
  }
  if (patch.name !== undefined) doc.name = patch.name;
  if (patch.customerType !== undefined) doc.customerType = patch.customerType;
  if (patch.address !== undefined) doc.address = patch.address;
  if (patch.notes !== undefined) doc.notes = patch.notes;
  if (patch.status !== undefined) doc.status = patch.status;
  doc.updatedBy = user._id;
  await doc.save();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    action: ActivityActionEnum.CUSTOMER_UPDATED,
    entityType: "customer",
    entityId: doc._id,
    oldValues,
    newValues: patch,
    ip,
  });

  return doc.toObject();
};

export const getCustomerSalesHistory = async (id, query, user) => {
  const customer = await getCustomer(id, user);
  const p = parsePagination(query ?? {}, {
    sortable: ["soldAt", "totalMinor"],
    defaultSort: "soldAt:desc",
  });

  const filter = {
    ownerId: user.ownerId,
    customerId: customer._id,
  };
  const branchScope = allowedBranchFilter(user);
  if (branchScope) filter.branchId = branchScope;

  const [rows, total, returnsCount] = await Promise.all([
    SalesInvoiceModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate("cashierId", "fullName")
      .lean(),
    SalesInvoiceModel.countDocuments(filter),
    SalesReturnModel.countDocuments({
      ownerId: user.ownerId,
      customerId: customer._id,
    }),
  ]);

  return {
    customer,
    returnsCount,
    count: rows.length,
    data: rows.map((r) => serializeSale(r, [], user.role)),
    meta: buildMeta({ ...p, total }),
  };
};

export const getCustomerLedger = async (id, query, user) => {
  const customer = await getCustomer(id, user);
  const p = parsePagination(query ?? {}, {
    sortable: ["createdAt"],
    defaultSort: "createdAt:desc",
    maxLimit: 100,
  });

  const filter = {
    ownerId: user.ownerId,
    customerId: customer._id,
  };

  const [rows, total, outstandingInvoices] = await Promise.all([
    CustomerLedgerModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate("performedBy", "fullName")
      .populate("salesInvoiceId", "invoiceNumber totalMinor unpaidMinor")
      .populate("salesReturnId", "returnNumber totalRefundMinor")
      .lean(),
    CustomerLedgerModel.countDocuments(filter),
    SalesInvoiceModel.find({
      ownerId: user.ownerId,
      customerId: customer._id,
      unpaidMinor: { $gt: 0 },
    })
      .select("invoiceNumber soldAt totalMinor paidMinor unpaidMinor paymentStatus")
      .sort({ soldAt: -1 })
      .limit(50)
      .lean(),
  ]);

  return {
    customer,
    outstandingInvoices,
    count: rows.length,
    data: rows,
    meta: buildMeta({ ...p, total }),
  };
};

/**
 * Atomic Customer Debt Collection / Account Deposit (Phase 7):
 * - Supports cash, wallet, bank_transfer, visa.
 * - Updates customer balance (+amountMinor) and appends immutable CustomerLedgerModel & SalePaymentModel.
 * - ONLY affects physical cash drawer (CashTransactionModel + ShiftModel.cashCollectionsTotalMinor)
 *   when paymentMethod === "cash".
 */
export const recordCustomerCollection = async (id, input, user, ip) => {
  await assertBranchAccess(user, input.branchId, { requireActive: true });

  if (input.idempotencyKey) {
    const existing = await SalePaymentModel.findOne({
      recordedBy: user._id,
      idempotencyKey: input.idempotencyKey,
    })
      .populate("customerId", "customerCode name phone balanceMinor")
      .populate("branchId", "name")
      .lean();
    if (existing) {
      return { payment: existing, duplicate: true };
    }
  }

  const now = new Date();
  const result = await runInTransaction(async (session) => {
    const customer = await CustomerModel.findOne({
      _id: id,
      ownerId: user.ownerId,
    }).session(session);
    if (!customer) throw NotFoundException({ message: "Customer not found" });

    const shift = await ShiftModel.findOne({
      ownerId: user.ownerId,
      branchId: input.branchId,
      status: ShiftStatusEnum.OPEN,
    }).session(session);

    const previousBalanceMinor = customer.balanceMinor ?? 0;
    const newBalanceMinor = previousBalanceMinor + input.amountMinor;
    customer.balanceMinor = newBalanceMinor;
    customer.lastTransactionAt = now;
    await customer.save({ session });

    const [payment] = await SalePaymentModel.create(
      [
        {
          ownerId: user.ownerId,
          branchId: input.branchId,
          shiftId: shift?._id ?? null,
          customerId: customer._id,
          kind: "customer_collection",
          direction: "in",
          paymentMethod: input.paymentMethod,
          amountMinor: input.amountMinor,
          referenceNumber: input.referenceNumber ?? null,
          notes: input.notes ?? null,
          recordedBy: user._id,
          recordedAt: now,
          idempotencyKey: input.idempotencyKey ?? null,
        },
      ],
      { session },
    );

    const [ledgerEntry] = await CustomerLedgerModel.create(
      [
        {
          ownerId: user.ownerId,
          branchId: input.branchId,
          customerId: customer._id,
          entryType: CustomerLedgerTypeEnum.DEBT_COLLECTION,
          deltaMinor: input.amountMinor,
          previousBalanceMinor,
          newBalanceMinor,
          paymentMethod: input.paymentMethod,
          salePaymentId: payment._id,
          description:
            input.notes ||
            `Customer payment received (${input.paymentMethod})`,
          performedBy: user._id,
          idempotencyKey: input.idempotencyKey
            ? `led-${input.idempotencyKey}`
            : null,
        },
      ],
      { session },
    );

    // STRICT CASH ISOLATION: Only cash collections affect physical cash drawer
    if (input.paymentMethod === PaymentMethodEnum.CASH && shift) {
      await CashTransactionModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: input.branchId,
            shiftId: shift._id,
            type: CashTransactionTypeEnum.CUSTOMER_COLLECTION,
            direction: CashDirectionEnum.IN,
            paymentMethod: PaymentMethodEnum.CASH,
            amountMinor: input.amountMinor,
            referenceType: "sale_payment",
            referenceId: payment._id,
            description: `Customer debt collection (${customer.name || customer.phone})`,
            performedBy: user._id,
          },
        ],
        { session },
      );

      await ShiftModel.updateOne(
        { _id: shift._id },
        { $inc: { cashCollectionsTotalMinor: input.amountMinor } },
        { session },
      );
    }

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: input.branchId,
      action: ActivityActionEnum.CUSTOMER_COLLECTION_RECORDED,
      entityType: "customer",
      entityId: customer._id,
      newValues: {
        paymentId: payment._id,
        amountMinor: input.amountMinor,
        paymentMethod: input.paymentMethod,
        previousBalanceMinor,
        newBalanceMinor,
      },
      ip,
      session,
    });

    return {
      customer: customer.toObject(),
      payment: payment.toObject(),
      ledgerEntry: ledgerEntry.toObject(),
      duplicate: false,
    };
  });

  return result;
};

/** Owner / authorized manual credit adjustment with mandatory audit trail */
export const adjustCustomerBalance = async (id, input, user, ip) => {
  if (input.branchId) {
    await assertBranchAccess(user, input.branchId, { requireActive: false });
  }

  return runInTransaction(async (session) => {
    const customer = await CustomerModel.findOne({
      _id: id,
      ownerId: user.ownerId,
    }).session(session);
    if (!customer) throw NotFoundException({ message: "Customer not found" });

    const previousBalanceMinor = customer.balanceMinor ?? 0;
    const newBalanceMinor = previousBalanceMinor + input.deltaMinor;
    customer.balanceMinor = newBalanceMinor;
    customer.lastTransactionAt = new Date();
    await customer.save({ session });

    const [ledgerEntry] = await CustomerLedgerModel.create(
      [
        {
          ownerId: user.ownerId,
          branchId: input.branchId ?? null,
          customerId: customer._id,
          entryType: CustomerLedgerTypeEnum.MANUAL_ADJUSTMENT,
          deltaMinor: input.deltaMinor,
          previousBalanceMinor,
          newBalanceMinor,
          description: input.reason,
          reason: input.reason,
          performedBy: user._id,
          idempotencyKey: input.idempotencyKey ?? null,
        },
      ],
      { session },
    );

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: input.branchId ?? null,
      action: ActivityActionEnum.CUSTOMER_BALANCE_ADJUSTED,
      entityType: "customer",
      entityId: customer._id,
      oldValues: { balanceMinor: previousBalanceMinor },
      newValues: { balanceMinor: newBalanceMinor, deltaMinor: input.deltaMinor },
      reason: input.reason,
      ip,
      session,
    });

    return {
      customer: customer.toObject(),
      ledgerEntry: ledgerEntry.toObject(),
    };
  });
};
