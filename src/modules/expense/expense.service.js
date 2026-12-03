import {
  ActivityActionEnum,
  CashDirectionEnum,
  CashTransactionTypeEnum,
  FileCategoryEnum,
  PaymentMethodEnum,
  RoleEnum,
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
  combineDateTime,
  parsePagination,
  toObjectId,
} from "../../common/utils/index.js";
import {
  CashTransactionModel,
  ExpenseCategoryModel,
  ExpenseModel,
  ShiftModel,
} from "../../DB/models/index.js";
import { assertBranchAccess } from "../../middleware/authorization.middleware.js";
import { savePrivateFile } from "../../middleware/uploadFiles.middleware.js";

export const listCategories = async (user) =>
  ExpenseCategoryModel.find({ ownerId: user.ownerId })
    .sort({ isDefault: -1, name: 1 })
    .lean();

export const createCategory = async (input, user) => {
  try {
    const [doc] = await ExpenseCategoryModel.create([
      { ...input, ownerId: user.ownerId },
    ]);
    return doc.toObject();
  } catch (e) {
    if (e.code === 11000) {
      throw ConflictException({ message: "Expense category already exists" });
    }
    throw e;
  }
};

export const updateCategory = async (id, patch, user) => {
  const doc = await ExpenseCategoryModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!doc) throw NotFoundException({ message: "Expense category not found" });
  Object.assign(doc, patch);
  await doc.save();
  return doc.toObject();
};

export const listExpenses = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["expenseDate", "amountMinor", "createdAt"],
    defaultSort: "expenseDate:desc",
  });
  const filter = { ownerId: user.ownerId, status: "active" };
  if (query.branchId) filter.branchId = toObjectId(query.branchId);
  if (query.categoryId) filter.categoryId = toObjectId(query.categoryId);
  if (query.from || query.to) {
    filter.expenseDate = {};
    if (query.from) filter.expenseDate.$gte = combineDateTime(query.from);
    if (query.to) filter.expenseDate.$lte = combineDateTime(query.to, "23:59");
  }

  const [rows, total, sumAgg] = await Promise.all([
    ExpenseModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate("categoryId", "name nameAr")
      .populate("createdBy", "fullName")
      .populate("receiptFileId", "originalName mimeType size")
      .lean(),
    ExpenseModel.countDocuments(filter),
    ExpenseModel.aggregate([
      { $match: filter },
      { $group: { _id: null, totalExpensesMinor: { $sum: "$amountMinor" } } },
    ]),
  ]);

  return {
    count: rows.length,
    totalExpensesMinor: sumAgg[0]?.totalExpensesMinor ?? 0,
    data: rows,
    meta: buildMeta({ ...p, total }),
  };
};

export const createExpense = async (input, receiptFile, user, ip) => {
  await assertBranchAccess(user, input.branchId, { requireActive: true });

  if (input.paymentMethod !== PaymentMethodEnum.CASH) {
    throw BadRequestException({ message: "Expenses must be recorded in cash only" });
  }

  const cat = await ExpenseCategoryModel.findOne({
    _id: input.categoryId,
    ownerId: user.ownerId,
  }).lean();
  if (!cat) throw NotFoundException({ message: "Expense category not found" });

  // Staff can only record drawer-paid cash expenses during an active shift
  const paidFromDrawer =
    user.role === RoleEnum.STAFF ? true : !!input.paidFromDrawer;

  const created = await runInTransaction(async (session) => {
    let shift = null;
    if (paidFromDrawer) {
      shift = await ShiftModel.findOne({
        ownerId: user.ownerId,
        branchId: input.branchId,
        status: ShiftStatusEnum.OPEN,
      }).session(session);
      if (!shift) {
        throw BadRequestException({
          message:
            "An active open shift is required on this branch to pay an expense from the cash drawer",
        });
      }
    }

    let receiptFileId;
    if (receiptFile) {
      const saved = await savePrivateFile({
        file: receiptFile,
        category: FileCategoryEnum.EXPENSE_RECEIPT,
        subDir: "expenses",
        ownerId: user.ownerId,
        uploadedBy: user._id,
        session,
      });
      receiptFileId = saved._id;
    }

    const [expense] = await ExpenseModel.create(
      [
        {
          ownerId: user.ownerId,
          branchId: input.branchId,
          categoryId: cat._id,
          shiftId: shift?._id ?? null,
          paidFromDrawer,
          paymentMethod: PaymentMethodEnum.CASH,
          amountMinor: input.amountMinor,
          expenseDate: combineDateTime(input.expenseDate),
          description: input.description,
          receiptFileId,
          createdBy: user._id,
        },
      ],
      { session },
    );

    if (shift) {
      await CashTransactionModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: input.branchId,
            shiftId: shift._id,
            type: CashTransactionTypeEnum.EXPENSE,
            direction: CashDirectionEnum.OUT,
            paymentMethod: PaymentMethodEnum.CASH,
            amountMinor: input.amountMinor,
            referenceType: "expense",
            referenceId: expense._id,
            description: `Expense (${cat.name}): ${input.description}`,
            performedBy: user._id,
          },
        ],
        { session },
      );

      await ShiftModel.updateOne(
        { _id: shift._id },
        { $inc: { cashExpensesTotalMinor: input.amountMinor } },
        { session },
      );
    }

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: input.branchId,
      action: ActivityActionEnum.EXPENSE_CREATED,
      entityType: "expense",
      entityId: expense._id,
      newValues: {
        category: cat.name,
        amountMinor: input.amountMinor,
        paidFromDrawer,
        paymentMethod: PaymentMethodEnum.CASH,
      },
      ip,
      session,
    });

    return expense;
  });

  return ExpenseModel.findById(created._id)
    .populate("branchId", "name")
    .populate("categoryId", "name nameAr")
    .populate("createdBy", "fullName")
    .lean();
};

export const updateExpense = async (id, patch, user, ip) => {
  const doc = await ExpenseModel.findOne({
    _id: id,
    ownerId: user.ownerId,
    status: "active",
  });
  if (!doc) throw NotFoundException({ message: "Expense not found" });
  if (doc.paidFromDrawer && patch.amountMinor !== undefined && patch.amountMinor !== doc.amountMinor) {
    throw ConflictException({
      message:
        "Cannot change amount of a cash-drawer expense directly; void and re-enter to keep shift cash reconciliation accurate",
    });
  }
  const oldValues = {
    categoryId: doc.categoryId,
    amountMinor: doc.amountMinor,
    description: doc.description,
  };
  if (patch.categoryId) doc.categoryId = patch.categoryId;
  if (patch.amountMinor !== undefined) doc.amountMinor = patch.amountMinor;
  if (patch.expenseDate) doc.expenseDate = combineDateTime(patch.expenseDate);
  if (patch.description !== undefined) doc.description = patch.description;
  doc.updatedBy = user._id;
  await doc.save();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: doc.branchId,
    action: ActivityActionEnum.EXPENSE_UPDATED,
    entityType: "expense",
    entityId: doc._id,
    oldValues,
    newValues: patch,
    ip,
  });

  return ExpenseModel.findById(doc._id)
    .populate("branchId", "name")
    .populate("categoryId", "name nameAr")
    .lean();
};

export const voidExpense = async (id, { reason }, user, ip) => {
  const doc = await ExpenseModel.findOne({
    _id: id,
    ownerId: user.ownerId,
    status: "active",
  });
  if (!doc) throw NotFoundException({ message: "Expense not found" });

  await runInTransaction(async (session) => {
    doc.status = "voided";
    doc.voidReason = reason;
    doc.updatedBy = user._id;
    await doc.save({ session });

    if (doc.shiftId) {
      const shift = await ShiftModel.findById(doc.shiftId).session(session);
      if (shift && shift.status === ShiftStatusEnum.OPEN) {
        await ShiftModel.updateOne(
          { _id: shift._id },
          { $inc: { cashExpensesTotalMinor: -doc.amountMinor } },
          { session },
        );
      }
    }

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: doc.branchId,
      action: ActivityActionEnum.EXPENSE_DELETED,
      entityType: "expense",
      entityId: doc._id,
      oldValues: { amountMinor: doc.amountMinor, status: "active" },
      newValues: { status: "voided" },
      reason,
      ip,
      session,
    });
  });

  return true;
};
