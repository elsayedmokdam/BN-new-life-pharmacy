/**
 * Supplier Purchase Returns & Supplier Credit Ledger Service.
 *
 * Business Rule:
 * - Purchase Return: Pharmacy -> Supplier -> Stock DECREASE (ONLY upon approval!).
 * - Linked strictly to an APPROVED original Purchase Invoice and its exact StockBatchModel.
 * - Creates an immutable SupplierCreditModel record (unique per purchaseReturnId).
 */
import {
  ActivityActionEnum,
  BatchStatusEnum,
  PurchaseReturnStatusEnum,
  PurchaseStatusEnum,
  StockMovementTypeEnum,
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
  escapeRegex,
  parsePagination,
} from "../../common/utils/index.js";
import {
  nextSequence,
  PharmacyStockModel,
  PurchaseInvoiceItemModel,
  PurchaseInvoiceModel,
  PurchaseReturnModel,
  StockBatchModel,
  StockMovementModel,
  SupplierCreditModel,
} from "../../DB/models/index.js";
import {
  allowedBranchFilter,
  assertBranchAccess,
} from "../../middleware/authorization.middleware.js";
import { refreshStockSummary } from "../accounting/fefo.service.js";
import { scheduleForecastRecalculation } from "../inventory/forecasting.service.js";
import { getTenantSettings } from "../settings/settings.service.js";
import { appendSupplierLedgerEntry } from "../supplier/supplierLedger.service.js";

export const verifyPurchaseReturnEligibility = async (
  { invoiceNumber, supplierId },
  user,
) => {
  const invoice = await PurchaseInvoiceModel.findOne({
    ownerId: user.ownerId,
    invoiceNumber: new RegExp(`^${escapeRegex(invoiceNumber.trim())}$`, "i"),
  })
    .populate("branchId", "name")
    .populate("supplierId", "name phone")
    .lean();

  if (!invoice) {
    throw NotFoundException({ message: "Original purchase invoice not found" });
  }
  await assertBranchAccess(user, invoice.branchId._id ?? invoice.branchId, {
    requireActive: false,
  });

  if (invoice.status !== PurchaseStatusEnum.APPROVED) {
    throw BadRequestException({
      message: "Only approved purchase invoices can have supplier returns",
    });
  }
  if (
    supplierId &&
    String(invoice.supplierId?._id ?? invoice.supplierId) !== String(supplierId)
  ) {
    throw BadRequestException({
      message: "Selected supplier does not match the original purchase invoice",
    });
  }

  const items = await PurchaseInvoiceItemModel.find({
    purchaseInvoiceId: invoice._id,
    ownerId: user.ownerId,
  })
    .populate("medicineId", "brandName brandNameAr barcode")
    .lean();

  const batchIds = items.map((i) => i.createdBatchId).filter(Boolean);
  const batches = await StockBatchModel.find({
    _id: { $in: batchIds },
    ownerId: user.ownerId,
  }).lean();
  const batchMap = new Map(batches.map((b) => [String(b._id), b]));

  const returnableItems = items.map((it) => {
    const batch = it.createdBatchId
      ? batchMap.get(String(it.createdBatchId))
      : null;
    const stripsFactor = Math.max(1, it.stripsPerPackSnapshot ?? 1);
    const totalReceivedBase =
      it.receivedBaseUnits ?? (it.quantity + (it.bonusQuantity ?? 0)) * stripsFactor;
    const alreadyReturnedBase =
      it.returnedBaseUnits ?? (it.returnedQuantity ?? 0) * stripsFactor;
    const remainingByInvoice = Math.max(0, totalReceivedBase - alreadyReturnedBase);
    const batchRemaining = batch?.remainingQuantity ?? 0;
    return {
      purchaseInvoiceItemId: it._id,
      medicineId: it.medicineId?._id ?? it.medicineId,
      medicineName: it.medicineId?.brandName ?? "—",
      batchId: it.createdBatchId ?? null,
      batchNumber: it.batchNumber,
      expiryDate: it.expiryDate,
      stripsPerPack: stripsFactor,
      originalQuantity: totalReceivedBase,
      returnedQuantity: alreadyReturnedBase,
      batchRemainingQuantity: batchRemaining,
      maxReturnable: Math.min(remainingByInvoice, batchRemaining),
      unitCostMinor: it.effectiveUnitCostMinor,
    };
  });

  return { verified: true, invoice, returnableItems };
};

export const listPurchaseReturns = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "totalAmountMinor", "status"],
    defaultSort: "createdAt:desc",
  });
  const filter = { ownerId: user.ownerId };
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) filter.branchId = branchScope;
  if (query.supplierId) filter.supplierId = query.supplierId;
  if (query.status) filter.status = query.status;

  const [rows, total] = await Promise.all([
    PurchaseReturnModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate("supplierId", "name")
      .populate("purchaseInvoiceId", "invoiceNumber")
      .populate("createdBy", "fullName")
      .populate("approvedBy", "fullName")
      .lean(),
    PurchaseReturnModel.countDocuments(filter),
  ]);

  return { count: rows.length, data: rows, meta: buildMeta({ ...p, total }) };
};

/** Creates a supplier purchase return in `pending_approval`. NEVER deducts stock until approved! */
export const createPurchaseReturn = async (input, user, ip) => {
  if (input.idempotencyKey) {
    const existing = await PurchaseReturnModel.findOne({
      createdBy: user._id,
      idempotencyKey: input.idempotencyKey,
    }).lean();
    if (existing) return existing;
  }

  const invoice = await PurchaseInvoiceModel.findOne({
    _id: input.purchaseInvoiceId,
    ownerId: user.ownerId,
  }).lean();
  if (!invoice) {
    throw NotFoundException({ message: "Original purchase invoice not found" });
  }
  await assertBranchAccess(user, invoice.branchId, { requireActive: true });

  if (invoice.status !== PurchaseStatusEnum.APPROVED) {
    throw BadRequestException({
      message: "Purchase returns can only be created for approved purchase invoices",
    });
  }

  const preparedItems = [];
  let totalAmountMinor = 0;

  for (const reqItem of input.items) {
    const origItem = await PurchaseInvoiceItemModel.findOne({
      _id: reqItem.purchaseInvoiceItemId,
      purchaseInvoiceId: invoice._id,
      ownerId: user.ownerId,
    })
      .populate("medicineId", "brandName")
      .lean();
    if (!origItem) {
      throw NotFoundException({ message: "Original purchase invoice item not found" });
    }
    if (!origItem.createdBatchId) {
      throw BadRequestException({
        message: `No stock batch linked to purchase item ${origItem.batchNumber}`,
      });
    }

    const batch = await StockBatchModel.findOne({
      _id: origItem.createdBatchId,
      ownerId: user.ownerId,
      branchId: invoice.branchId,
    }).lean();
    if (!batch) {
      throw NotFoundException({ message: `Batch ${origItem.batchNumber} not found` });
    }

    const stripsFactor = Math.max(1, origItem.stripsPerPackSnapshot ?? 1);
    const totalReceivedBase =
      origItem.receivedBaseUnits ??
      (origItem.quantity + (origItem.bonusQuantity ?? 0)) * stripsFactor;
    const alreadyReturnedBase =
      origItem.returnedBaseUnits ?? (origItem.returnedQuantity ?? 0) * stripsFactor;
    const remainingByInvoice = Math.max(
      0,
      totalReceivedBase - alreadyReturnedBase,
    );
    const maxAllowed = Math.min(remainingByInvoice, batch.remainingQuantity);
    if (reqItem.quantity > maxAllowed) {
      throw BadRequestException({
        message: `Cannot return ${reqItem.quantity} units of batch ${origItem.batchNumber} (max returnable: ${maxAllowed})`,
      });
    }

    const lineTotalMinor = reqItem.quantity * origItem.effectiveUnitCostMinor;
    totalAmountMinor += lineTotalMinor;
    preparedItems.push({
      purchaseInvoiceItemId: origItem._id,
      medicineId: origItem.medicineId?._id ?? origItem.medicineId,
      medicineNameSnapshot: origItem.medicineId?.brandName ?? "Medicine",
      batchId: batch._id,
      batchNumber: origItem.batchNumber,
      quantity: reqItem.quantity,
      unitCostMinor: origItem.effectiveUnitCostMinor,
      lineTotalMinor,
    });
  }

  const seq = await nextSequence(`pur_return_${user.ownerId}`);
  const returnNumber = `PRET-${String(seq).padStart(6, "0")}`;

  const created = await PurchaseReturnModel.create({
    ownerId: user.ownerId,
    branchId: invoice.branchId,
    supplierId: invoice.supplierId,
    purchaseInvoiceId: invoice._id,
    returnNumber,
    status: PurchaseReturnStatusEnum.PENDING_APPROVAL,
    items: preparedItems,
    totalAmountMinor,
    reason: input.reason,
    createdBy: user._id,
    idempotencyKey: input.idempotencyKey,
  });

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: invoice.branchId,
    action: ActivityActionEnum.PURCHASE_RETURN_CREATED,
    entityType: "purchase_return",
    entityId: created._id,
    newValues: {
      returnNumber,
      purchaseInvoiceId: invoice._id,
      totalAmountMinor,
      itemsCount: preparedItems.length,
    },
    reason: input.reason,
    ip,
  });

  return created.toObject();
};

/**
 * Atomic Purchase Return Approval:
 * Claims `pending_approval -> approved`, deducts exact batch quantities, updates stock summary,
 * writes `PURCHASE_RETURN_OUT` stock movements, and generates a single immutable `SupplierCreditModel`.
 */
export const approvePurchaseReturn = async (id, user, ip) => {
  const existing = await PurchaseReturnModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  }).lean();
  if (!existing) throw NotFoundException({ message: "Purchase return not found" });
  await assertBranchAccess(user, existing.branchId, { requireActive: true });

  const settings = await getTenantSettings(user.ownerId);
  const creditSeq = await nextSequence(`sup_credit_${user.ownerId}`);
  const creditNumber = `CRD-${String(creditSeq).padStart(6, "0")}`;

  const approvedDoc = await runInTransaction(async (session) => {
    const claimed = await PurchaseReturnModel.findOneAndUpdate(
      {
        _id: id,
        ownerId: user.ownerId,
        status: PurchaseReturnStatusEnum.PENDING_APPROVAL,
      },
      {
        $set: {
          status: PurchaseReturnStatusEnum.APPROVED,
          approvedBy: user._id,
          approvedAt: new Date(),
        },
      },
      { new: true, session },
    );
    if (!claimed) {
      throw ConflictException({
        message: "Purchase return is already approved or rejected",
      });
    }

    for (const item of claimed.items) {
      const origItem = await PurchaseInvoiceItemModel.findOne({
        _id: item.purchaseInvoiceItemId,
        ownerId: user.ownerId,
      }).session(session);
      if (!origItem) {
        throw NotFoundException({ message: "Original purchase item not found" });
      }
      const stripsFactor = Math.max(1, origItem.stripsPerPackSnapshot ?? 1);
      const totalReceivedBase =
        origItem.receivedBaseUnits ??
        (origItem.quantity + (origItem.bonusQuantity ?? 0)) * stripsFactor;
      const alreadyReturnedBase =
        origItem.returnedBaseUnits ?? (origItem.returnedQuantity ?? 0) * stripsFactor;
      if (alreadyReturnedBase + item.quantity > totalReceivedBase) {
        throw BadRequestException({
          message: `Return quantity exceeds remaining returnable quantity for batch ${item.batchNumber}`,
        });
      }

      // Atomically deduct from exact batch (prevents negative stock!)
      const batch = await StockBatchModel.findOneAndUpdate(
        {
          _id: item.batchId,
          ownerId: user.ownerId,
          branchId: claimed.branchId,
          remainingQuantity: { $gte: item.quantity },
        },
        { $inc: { remainingQuantity: -item.quantity } },
        { new: true, session },
      );
      if (!batch) {
        throw BadRequestException({
          message: `Insufficient remaining quantity in batch ${item.batchNumber} to complete supplier return`,
        });
      }
      if (batch.remainingQuantity === 0) {
        batch.status = BatchStatusEnum.DEPLETED;
        await batch.save({ session });
      }

      origItem.returnedBaseUnits = alreadyReturnedBase + item.quantity;
      origItem.returnedQuantity = Math.floor(origItem.returnedBaseUnits / stripsFactor);
      await origItem.save({ session });

      const stock = await PharmacyStockModel.findOne({
        ownerId: user.ownerId,
        branchId: claimed.branchId,
        medicineId: item.medicineId,
      }).session(session);
      const before = stock?.availableQuantity ?? 0;

      await refreshStockSummary({
        session,
        ownerId: user.ownerId,
        branchId: claimed.branchId,
        medicineId: item.medicineId,
        timezone: settings.timezone,
      });

      await StockMovementModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: claimed.branchId,
            medicineId: item.medicineId,
            batchId: batch._id,
            type: StockMovementTypeEnum.PURCHASE_RETURN_OUT,
            quantityDelta: -item.quantity,
            unitCostMinor: item.unitCostMinor,
            totalCostMinor: -item.lineTotalMinor,
            balanceBefore: before,
            balanceAfter: Math.max(0, before - item.quantity),
            referenceType: "purchase_return",
            referenceId: claimed._id,
            reason: `Supplier return ${claimed.returnNumber}: ${claimed.reason}`,
            performedBy: user._id,
          },
        ],
        { session },
      );
    }

    const [credit] = await SupplierCreditModel.create(
      [
        {
          ownerId: user.ownerId,
          branchId: claimed.branchId,
          supplierId: claimed.supplierId,
          purchaseInvoiceId: claimed.purchaseInvoiceId,
          purchaseReturnId: claimed._id,
          creditNumber,
          amountMinor: claimed.totalAmountMinor,
          status: "open",
          notes: `Supplier credit for purchase return ${claimed.returnNumber}: ${claimed.reason}`,
          createdBy: user._id,
        },
      ],
      { session },
    );

    claimed.supplierCreditId = credit._id;
    await claimed.save({ session });

    // Record ONCE in SupplierLedgerModel (never double-count linked SupplierCredit!)
    if (claimed.supplierId && claimed.totalAmountMinor > 0) {
      await appendSupplierLedgerEntry({
        session,
        ownerId: user.ownerId,
        branchId: claimed.branchId,
        supplierId: claimed.supplierId,
        type: SupplierLedgerTypeEnum.PURCHASE_RETURN_APPROVED,
        deltaMinor: -claimed.totalAmountMinor,
        sourceType: "purchase_return",
        sourceId: claimed._id,
        referenceNumber: claimed.returnNumber,
        description: `Purchase return ${claimed.returnNumber}: ${claimed.reason}`,
        occurredAt: claimed.approvedAt || new Date(),
        performedBy: user._id,
      });
    }

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: claimed.branchId,
      action: ActivityActionEnum.PURCHASE_RETURN_APPROVED,
      entityType: "purchase_return",
      entityId: claimed._id,
      newValues: {
        returnNumber: claimed.returnNumber,
        creditNumber,
        amountMinor: claimed.totalAmountMinor,
      },
      ip,
      session,
    });

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: claimed.branchId,
      action: ActivityActionEnum.SUPPLIER_CREDIT_CREATED,
      entityType: "supplier_credit",
      entityId: credit._id,
      newValues: { creditNumber, amountMinor: credit.amountMinor },
      ip,
      session,
    });

    return claimed.toObject();
  });

  await scheduleForecastRecalculation({
    ownerId: user.ownerId,
    pairs: (approvedDoc.items ?? []).map((it) => ({
      branchId: approvedDoc.branchId,
      medicineId: it.medicineId,
    })),
  });

  return approvedDoc;
};

export const rejectPurchaseReturn = async (id, { reason }, user, ip) => {
  const doc = await PurchaseReturnModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!doc) throw NotFoundException({ message: "Purchase return not found" });
  await assertBranchAccess(user, doc.branchId, { requireActive: false });
  if (doc.status !== PurchaseReturnStatusEnum.PENDING_APPROVAL) {
    throw ConflictException({
      message: "Only pending purchase returns can be rejected",
    });
  }

  doc.status = PurchaseReturnStatusEnum.REJECTED;
  doc.rejectedBy = user._id;
  doc.rejectedAt = new Date();
  doc.rejectReason = reason;
  await doc.save();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: doc.branchId,
    action: ActivityActionEnum.PURCHASE_RETURN_REJECTED,
    entityType: "purchase_return",
    entityId: doc._id,
    newValues: { status: PurchaseReturnStatusEnum.REJECTED },
    reason,
    ip,
  });

  return doc.toObject();
};

export const listSupplierCredits = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "amountMinor"],
    defaultSort: "createdAt:desc",
  });
  const filter = { ownerId: user.ownerId };
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) filter.branchId = branchScope;
  if (query.supplierId) filter.supplierId = query.supplierId;
  if (query.status) filter.status = query.status;

  const [rows, total] = await Promise.all([
    SupplierCreditModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate("supplierId", "name")
      .populate("purchaseInvoiceId", "invoiceNumber")
      .populate("purchaseReturnId", "returnNumber")
      .lean(),
    SupplierCreditModel.countDocuments(filter),
  ]);

  return { count: rows.length, data: rows, meta: buildMeta({ ...p, total }) };
};
