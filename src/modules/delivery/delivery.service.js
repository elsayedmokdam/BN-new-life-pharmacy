import {
  ActivityActionEnum,
  BatchStatusEnum,
  CashDirectionEnum,
  CashTransactionTypeEnum,
  CustomerLedgerTypeEnum,
  DeliveryStatusEnum,
  FileCategoryEnum,
  NotificationTypeEnum,
  PaymentMethodEnum,
  SaleInvoiceTypeEnum,
  SalePaymentKindEnum,
  SalePaymentStatusEnum,
  SalePaymentSummaryEnum,
  SaleStatusEnum,
  ShiftStatusEnum,
  StockMovementTypeEnum,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { runInTransaction } from "../../common/services/db.transaction.js";
import {
  notifyOwner,
  resolveLowStockAlert,
} from "../../common/services/notification.service.js";
import {
  buildMeta,
  combineDateTime,
  escapeRegex,
  parsePagination,
  toObjectId,
} from "../../common/utils/index.js";
import {
  CashTransactionModel,
  CustomerLedgerModel,
  CustomerModel,
  DeliveryCollectionModel,
  DeliveryPersonModel,
  PharmacyStockModel,
  SalePaymentModel,
  SalesInvoiceItemModel,
  SalesInvoiceModel,
  ShiftModel,
  StockBatchModel,
  StockMovementModel,
} from "../../DB/models/index.js";
import {
  allowedBranchFilter,
  assertBranchAccess,
} from "../../middleware/authorization.middleware.js";
import { savePrivateFile } from "../../middleware/uploadFiles.middleware.js";
import { refreshStockSummary } from "../accounting/fefo.service.js";
import { formatMinor } from "../accounting/money.js";
import { serializeSale } from "../sale/sale.serializer.js";
import { getTenantSettings } from "../settings/settings.service.js";

export const OPEN_DELIVERY_STATUSES = [
  DeliveryStatusEnum.PREPARING,
  DeliveryStatusEnum.OUT_FOR_DELIVERY,
  DeliveryStatusEnum.DELIVERED_AWAITING_COLLECTION,
  DeliveryStatusEnum.RETURNED_AWAITING_RECONCILIATION,
];

export const DELIVERY_TRANSITIONS = Object.freeze({
  [DeliveryStatusEnum.PREPARING]: [
    DeliveryStatusEnum.OUT_FOR_DELIVERY,
    DeliveryStatusEnum.DELIVERED_AWAITING_COLLECTION,
    DeliveryStatusEnum.CANCELLED,
    DeliveryStatusEnum.FAILED,
  ],
  [DeliveryStatusEnum.OUT_FOR_DELIVERY]: [
    DeliveryStatusEnum.DELIVERED_AWAITING_COLLECTION,
    DeliveryStatusEnum.RETURNED_AWAITING_RECONCILIATION,
    DeliveryStatusEnum.CANCELLED,
    DeliveryStatusEnum.FAILED,
  ],
  [DeliveryStatusEnum.DELIVERED_AWAITING_COLLECTION]: [
    DeliveryStatusEnum.RETURNED_AWAITING_RECONCILIATION,
    DeliveryStatusEnum.COMPLETED,
    DeliveryStatusEnum.CANCELLED,
    DeliveryStatusEnum.FAILED,
  ],
  [DeliveryStatusEnum.RETURNED_AWAITING_RECONCILIATION]: [
    DeliveryStatusEnum.COMPLETED,
    DeliveryStatusEnum.CANCELLED,
    DeliveryStatusEnum.FAILED,
  ],
  [DeliveryStatusEnum.COMPLETED]: [],
  [DeliveryStatusEnum.CANCELLED]: [],
  [DeliveryStatusEnum.FAILED]: [],
});

export const assertValidDeliveryTransition = (currentStatus, nextStatus) => {
  if (currentStatus === nextStatus) return true;
  const allowed = DELIVERY_TRANSITIONS[currentStatus] ?? [];
  if (!allowed.includes(nextStatus)) {
    throw BadRequestException({
      message: `Cannot transition delivery status from "${currentStatus}" to "${nextStatus}"`,
    });
  }
  return true;
};

/**
 * Pure delivery collection reconciliation calculator (Policy 2):
 * - Exact match: shortfall = 0, excess = 0 -> PAID & COMPLETED.
 * - Shortfall (collected < expected): mandatory discrepancyReason (>= 3 chars) +
 *   explicit shortfallAttribution: "customer_unpaid" (requires linked customer, posts debt)
 *   OR "rider_shortage" (tracks rider shortage discrepancy on invoice & collection record).
 * - Excess (collected > expected): mandatory discrepancyReason (>= 3 chars).
 */
export const computeDeliveryReconciliation = ({
  expectedAmountMinor,
  collectedAmountMinor,
  shortfallAttribution = null,
  discrepancyReason = null,
  hasCustomer = false,
}) => {
  const expected = Math.max(0, Math.trunc(expectedAmountMinor || 0));
  const collected = Math.max(0, Math.trunc(collectedAmountMinor || 0));
  const reason = typeof discrepancyReason === "string" ? discrepancyReason.trim() : "";

  const shortfallMinor = collected < expected ? expected - collected : 0;
  const excessMinor = collected > expected ? collected - expected : 0;
  const isDiscrepancy = shortfallMinor > 0 || excessMinor > 0;

  if (shortfallMinor > 0) {
    if (reason.length < 3) {
      throw BadRequestException({
        message: "Discrepancy explanation (at least 3 characters) is required when collected amount is less than expected",
      });
    }
    if (
      shortfallAttribution !== "customer_unpaid" &&
      shortfallAttribution !== "rider_shortage"
    ) {
      throw BadRequestException({
        message:
          "Shortfall attribution is required: choose either 'customer_unpaid' or 'rider_shortage'",
      });
    }
    if (shortfallAttribution === "customer_unpaid" && !hasCustomer) {
      throw BadRequestException({
        message:
          "A customer must be linked to the invoice to record a shortfall as customer unpaid balance",
      });
    }
  }

  if (excessMinor > 0 && reason.length < 3) {
    throw BadRequestException({
      message:
        "Discrepancy explanation (at least 3 characters) is required when collected amount exceeds expected amount",
    });
  }

  const customerDebtDeltaMinor =
    shortfallMinor > 0 && shortfallAttribution === "customer_unpaid"
      ? shortfallMinor
      : 0;
  const riderShortageMinor =
    shortfallMinor > 0 && shortfallAttribution === "rider_shortage"
      ? shortfallMinor
      : 0;

  const remainingUnpaidMinor = customerDebtDeltaMinor;
  const resultingPaymentStatus =
    remainingUnpaidMinor === 0
      ? SalePaymentStatusEnum.PAID
      : collected > 0
        ? SalePaymentStatusEnum.PARTIAL
        : SalePaymentStatusEnum.UNPAID;

  return {
    expectedAmountMinor: expected,
    collectedAmountMinor: collected,
    shortfallMinor,
    excessMinor,
    isDiscrepancy,
    shortfallAttribution: shortfallMinor > 0 ? shortfallAttribution : null,
    discrepancyReason: isDiscrepancy ? reason : null,
    customerDebtDeltaMinor,
    riderShortageMinor,
    remainingUnpaidMinor,
    resultingPaymentStatus,
    resultingDeliveryStatus: DeliveryStatusEnum.COMPLETED,
    resultingSaleStatus: SaleStatusEnum.COMPLETED,
  };
};

export const listPendingDeliveries = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["soldAt", "totalMinor", "invoiceNumber", "deliveryStatus"],
    defaultSort: "soldAt:desc",
  });
  const filter = {
    ownerId: user.ownerId,
    invoiceType: SaleInvoiceTypeEnum.DELIVERY,
  };
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) filter.branchId = branchScope;

  if (query.deliveryStatus) {
    filter.deliveryStatus = query.deliveryStatus;
  } else if (!query.includeSettled) {
    filter.deliveryStatus = { $in: OPEN_DELIVERY_STATUSES };
  }

  if (query.deliveryAssigneeId) {
    filter.deliveryAssigneeId = toObjectId(query.deliveryAssigneeId);
  }
  if (query.from || query.to) {
    filter.soldAt = {};
    if (query.from) filter.soldAt.$gte = combineDateTime(query.from);
    if (query.to) filter.soldAt.$lte = combineDateTime(query.to, "23:59");
  }
  if (query.search?.trim()) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i");
    filter.$or = [
      { invoiceNumber: rx },
      { "customerSnapshot.name": rx },
      { "customerSnapshot.phone": rx },
      { deliveryPhone: rx },
      { deliveryAddress: rx },
      { "deliveryAssigneeSnapshot.fullName": rx },
    ];
  }

  const openSummaryFilter = {
    ownerId: user.ownerId,
    invoiceType: SaleInvoiceTypeEnum.DELIVERY,
    deliveryStatus: { $in: OPEN_DELIVERY_STATUSES },
    ...(branchScope ? { branchId: branchScope } : {}),
  };

  const [rows, total, openSummaryAgg] = await Promise.all([
    SalesInvoiceModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate("cashierId", "fullName")
      .lean(),
    SalesInvoiceModel.countDocuments(filter),
    SalesInvoiceModel.aggregate([
      { $match: openSummaryFilter },
      {
        $group: {
          _id: null,
          pendingCount: { $sum: 1 },
          pendingExpectedMinor: { $sum: "$unpaidMinor" },
          pendingTotalMinor: { $sum: "$totalMinor" },
        },
      },
    ]),
  ]);

  // Attach collection records for listed invoices
  const invoiceIds = rows.map((r) => r._id);
  const collections = invoiceIds.length
    ? await DeliveryCollectionModel.find({
        ownerId: user.ownerId,
        salesInvoiceId: { $in: invoiceIds },
      })
        .sort({ reconciledAt: -1 })
        .populate("reconciledBy", "fullName")
        .lean()
    : [];
  const collectionsByInvoice = new Map();
  for (const c of collections) {
    const k = String(c.salesInvoiceId);
    if (!collectionsByInvoice.has(k)) collectionsByInvoice.set(k, []);
    collectionsByInvoice.get(k).push(c);
  }

  const openSummary = openSummaryAgg[0] ?? {
    pendingCount: 0,
    pendingExpectedMinor: 0,
    pendingTotalMinor: 0,
  };

  return {
    count: rows.length,
    summary: {
      pendingCount: openSummary.pendingCount,
      pendingExpectedMinor: openSummary.pendingExpectedMinor,
      pendingTotalMinor: openSummary.pendingTotalMinor,
    },
    data: rows.map((r) => ({
      ...serializeSale(r, [], user.role),
      deliveryCollections: collectionsByInvoice.get(String(r._id)) ?? [],
    })),
    meta: buildMeta({ ...p, total }),
  };
};

export const updateDeliveryStatus = async (
  saleId,
  { deliveryStatus, deliveryAssigneeId, note },
  user,
  ip,
) => {
  const sale = await SalesInvoiceModel.findOne({
    _id: saleId,
    ownerId: user.ownerId,
  });
  if (!sale) throw NotFoundException({ message: "Sales invoice not found" });
  await assertBranchAccess(user, sale.branchId, { requireActive: false });

  if (sale.invoiceType !== SaleInvoiceTypeEnum.DELIVERY) {
    throw BadRequestException({
      message: "This invoice is not a delivery invoice",
    });
  }

  assertValidDeliveryTransition(sale.deliveryStatus, deliveryStatus);

  const prevStatus = sale.deliveryStatus;
  if (deliveryAssigneeId) {
    const assignee = await DeliveryPersonModel.findOne({
      _id: deliveryAssigneeId,
      ownerId: user.ownerId,
      isActive: true,
    }).lean();
    if (!assignee) {
      throw NotFoundException({
        message: "Selected delivery person not found or inactive",
      });
    }
    sale.deliveryAssigneeId = assignee._id;
    sale.deliveryAssigneeSnapshot = {
      deliveryPersonId: assignee._id,
      type: assignee.type,
      fullName: assignee.fullName,
      phone: assignee.phone,
      companyName: assignee.companyName ?? null,
      vehicleType: assignee.vehicleType ?? null,
      plateNumber: assignee.plateNumber ?? null,
      employeeId: assignee.employeeId ?? null,
    };
  }

  sale.deliveryStatus = deliveryStatus;
  sale.deliveryTimeline.push({
    status: deliveryStatus,
    at: new Date(),
    by: user._id,
    note: note?.trim() || null,
  });
  await sale.save();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: sale.branchId,
    action: ActivityActionEnum.DELIVERY_STATUS_UPDATED,
    entityType: "sales_invoice",
    entityId: sale._id,
    oldValues: { deliveryStatus: prevStatus },
    newValues: {
      deliveryStatus,
      deliveryAssigneeId: sale.deliveryAssigneeId,
    },
    reason: note,
    ip,
  });

  const populated = await SalesInvoiceModel.findById(sale._id)
    .populate("branchId", "name")
    .populate("cashierId", "fullName")
    .lean();
  return serializeSale(populated, [], user.role);
};

export const reconcileDeliveryCollection = async (
  saleId,
  input,
  uploadedFile,
  user,
  ip,
) => {
  if (input.idempotencyKey) {
    const existing = await DeliveryCollectionModel.findOne({
      reconciledBy: user._id,
      idempotencyKey: input.idempotencyKey,
    }).lean();
    if (existing) {
      const existingSale = await SalesInvoiceModel.findById(
        existing.salesInvoiceId,
      )
        .populate("branchId", "name")
        .populate("cashierId", "fullName")
        .lean();
      return {
        duplicate: true,
        collection: existing,
        sale: serializeSale(existingSale, [], user.role),
      };
    }
  }

  const now = new Date();
  let notificationPayload = null;

  const result = await runInTransaction(async (session) => {
    const sale = await SalesInvoiceModel.findOne({
      _id: saleId,
      ownerId: user.ownerId,
    }).session(session);
    if (!sale) throw NotFoundException({ message: "Sales invoice not found" });
    await assertBranchAccess(user, sale.branchId, { requireActive: true });

    if (sale.invoiceType !== SaleInvoiceTypeEnum.DELIVERY) {
      throw BadRequestException({
        message: "This invoice is not a delivery invoice",
      });
    }
    if (!OPEN_DELIVERY_STATUSES.includes(sale.deliveryStatus)) {
      throw ConflictException({
        message: `Delivery invoice is already finalized with status "${sale.deliveryStatus}"`,
      });
    }

    const expectedAmountMinor = Math.max(
      0,
      sale.unpaidMinor ?? sale.totalMinor - (sale.paidMinor ?? 0),
    );
    const calc = computeDeliveryReconciliation({
      expectedAmountMinor,
      collectedAmountMinor: input.collectedAmountMinor,
      shortfallAttribution: input.shortfallAttribution ?? null,
      discrepancyReason: input.discrepancyReason ?? null,
      hasCustomer: Boolean(sale.customerId),
    });

    const method = input.paymentMethod ?? PaymentMethodEnum.CASH;
    let activeShiftId = null;

    if (method === PaymentMethodEnum.CASH && calc.collectedAmountMinor > 0) {
      const shift = await ShiftModel.findOne({
        ownerId: user.ownerId,
        branchId: sale.branchId,
        status: ShiftStatusEnum.OPEN,
      }).session(session);
      if (!shift) {
        throw BadRequestException({
          message:
            "An open shift on this branch is required to receive delivery cash into the drawer",
        });
      }
      activeShiftId = shift._id;

      await ShiftModel.updateOne(
        { _id: shift._id },
        { $inc: { cashCollectionsTotalMinor: calc.collectedAmountMinor } },
        { session },
      );

      await CashTransactionModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: sale.branchId,
            shiftId: shift._id,
            type: CashTransactionTypeEnum.DELIVERY_COLLECTION,
            direction: CashDirectionEnum.IN,
            paymentMethod: PaymentMethodEnum.CASH,
            amountMinor: calc.collectedAmountMinor,
            referenceType: "sales_invoice",
            referenceId: sale._id,
            description: `Delivery cash collected for ${sale.invoiceNumber}`,
            performedBy: user._id,
          },
        ],
        { session },
      );
    }

    let receiptFileId = null;
    if (uploadedFile) {
      const savedFile = await savePrivateFile({
        file: uploadedFile,
        category: FileCategoryEnum.DELIVERY_RECEIPT,
        subDir: "delivery-receipts",
        ownerId: user.ownerId,
        uploadedBy: user._id,
        session,
      });
      receiptFileId = savedFile._id;
    }

    const [collection] = await DeliveryCollectionModel.create(
      [
        {
          ownerId: user.ownerId,
          branchId: sale.branchId,
          salesInvoiceId: sale._id,
          shiftId: activeShiftId,
          deliveryAssigneeId: sale.deliveryAssigneeId ?? null,
          deliveryAssigneeSnapshot: sale.deliveryAssigneeSnapshot
            ? {
                fullName: sale.deliveryAssigneeSnapshot.fullName,
                phone: sale.deliveryAssigneeSnapshot.phone,
                type: sale.deliveryAssigneeSnapshot.type,
                companyName: sale.deliveryAssigneeSnapshot.companyName ?? null,
              }
            : null,
          expectedAmountMinor: calc.expectedAmountMinor,
          collectedAmountMinor: calc.collectedAmountMinor,
          shortfallMinor: calc.shortfallMinor,
          excessMinor: calc.excessMinor,
          shortfallAttribution: calc.shortfallAttribution,
          discrepancyReason: calc.discrepancyReason,
          paymentMethod: method,
          referenceNumber: input.referenceNumber?.trim() || null,
          receiptFileId,
          notes: input.notes?.trim() || null,
          reconciledBy: user._id,
          reconciledAt: now,
          idempotencyKey: input.idempotencyKey || null,
        },
      ],
      { session },
    );

    if (calc.collectedAmountMinor > 0) {
      await SalePaymentModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: sale.branchId,
            shiftId: activeShiftId,
            salesInvoiceId: sale._id,
            customerId: sale.customerId ?? null,
            kind: SalePaymentKindEnum.DELIVERY_COLLECTION,
            direction: "in",
            paymentMethod: method,
            amountMinor: calc.collectedAmountMinor,
            referenceNumber: input.referenceNumber?.trim() || null,
            notes: input.notes?.trim() || `Delivery collection for ${sale.invoiceNumber}`,
            recordedBy: user._id,
            recordedAt: now,
            idempotencyKey: input.idempotencyKey
              ? `dc:${input.idempotencyKey}`
              : null,
          },
        ],
        { session },
      );

      // Append/merge payment line on invoice
      const existingLine = (sale.payments ?? []).find(
        (p) => p.paymentMethod === method,
      );
      if (existingLine) {
        existingLine.amountMinor += calc.collectedAmountMinor;
      } else {
        sale.payments.push({
          paymentMethod: method,
          amountMinor: calc.collectedAmountMinor,
          referenceNumber: input.referenceNumber?.trim() || null,
        });
      }

      const distinctMethods = new Set(sale.payments.map((p) => p.paymentMethod));
      sale.paymentMethod =
        distinctMethods.size > 1
          ? SalePaymentSummaryEnum.MIXED
          : distinctMethods.size === 1
            ? [...distinctMethods][0]
            : SalePaymentSummaryEnum.UNPAID;
      sale.paidMinor = (sale.paidMinor ?? 0) + calc.collectedAmountMinor;
      if (method === PaymentMethodEnum.CASH) {
        sale.cashReceivedMinor =
          (sale.cashReceivedMinor ?? 0) + calc.collectedAmountMinor;
      }
    }

    // If customer_unpaid shortfall, write immutable CustomerLedger charge
    if (calc.customerDebtDeltaMinor > 0 && sale.customerId) {
      const customerDoc = await CustomerModel.findOne({
        _id: sale.customerId,
        ownerId: user.ownerId,
      }).session(session);
      if (customerDoc) {
        const prevBal = customerDoc.balanceMinor ?? 0;
        const nextBal = prevBal - calc.customerDebtDeltaMinor;
        await CustomerLedgerModel.create(
          [
            {
              ownerId: user.ownerId,
              branchId: sale.branchId,
              customerId: customerDoc._id,
              entryType: CustomerLedgerTypeEnum.SALE_CHARGE,
              deltaMinor: -calc.customerDebtDeltaMinor,
              previousBalanceMinor: prevBal,
              newBalanceMinor: nextBal,
              salesInvoiceId: sale._id,
              description: `Delivery unpaid remainder on ${sale.invoiceNumber}: ${calc.discrepancyReason}`,
              performedBy: user._id,
            },
          ],
          { session },
        );
        customerDoc.balanceMinor = nextBal;
        customerDoc.lastTransactionAt = now;
        await customerDoc.save({ session });
      }
    }

    sale.unpaidMinor = calc.remainingUnpaidMinor;
    sale.paymentStatus = calc.resultingPaymentStatus;
    sale.deliveryStatus = calc.resultingDeliveryStatus;
    sale.status = calc.resultingSaleStatus;
    sale.deliverySettledAt = now;
    sale.deliveryShortfallAttribution = calc.shortfallAttribution;
    sale.deliveryRiderShortageMinor = calc.riderShortageMinor;
    sale.deliveryTimeline.push({
      status: DeliveryStatusEnum.COMPLETED,
      at: now,
      by: user._id,
      note:
        calc.discrepancyReason ||
        input.notes?.trim() ||
        `Collected ${formatMinor(calc.collectedAmountMinor)} (${method})`,
    });

    await sale.save({ session });

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: sale.branchId,
      action: ActivityActionEnum.DELIVERY_CASH_COLLECTED,
      entityType: "delivery_collection",
      entityId: collection._id,
      newValues: {
        salesInvoiceId: sale._id,
        invoiceNumber: sale.invoiceNumber,
        expectedAmountMinor: calc.expectedAmountMinor,
        collectedAmountMinor: calc.collectedAmountMinor,
        shortfallMinor: calc.shortfallMinor,
        excessMinor: calc.excessMinor,
        shortfallAttribution: calc.shortfallAttribution,
        paymentMethod: method,
      },
      reason: calc.discrepancyReason || input.notes,
      ip,
      session,
    });

    if (calc.isDiscrepancy) {
      notificationPayload = {
        ownerId: user.ownerId,
        branchId: sale.branchId,
        type: NotificationTypeEnum.DELIVERY_EXCEPTION,
        preferenceKey: "deliveryAlerts",
        alertKey: `delivery_discrepancy:${sale._id}`,
        title: `Delivery Cash Discrepancy — ${sale.invoiceNumber}`,
        titleAr: `فرق تحصيل توصيل — ${sale.invoiceNumber}`,
        message: `Expected ${formatMinor(calc.expectedAmountMinor)}, collected ${formatMinor(calc.collectedAmountMinor)}. Reason: ${calc.discrepancyReason}`,
        messageAr: `المتوقع ${formatMinor(calc.expectedAmountMinor)}، المحصّل ${formatMinor(calc.collectedAmountMinor)}. السبب: ${calc.discrepancyReason}`,
        severity: calc.shortfallMinor > 0 ? "critical" : "warning",
        entityType: "sales_invoice",
        entityId: sale._id,
        actionUrl: "/owner/sales?tab=deliveries",
        metadata: {
          invoiceNumber: sale.invoiceNumber,
          expectedAmountMinor: calc.expectedAmountMinor,
          collectedAmountMinor: calc.collectedAmountMinor,
          shortfallMinor: calc.shortfallMinor,
          excessMinor: calc.excessMinor,
          shortfallAttribution: calc.shortfallAttribution,
        },
      };
    }

    return { collection: collection.toObject(), saleId: sale._id };
  });

  if (notificationPayload) {
    await notifyOwner(notificationPayload);
  }

  const populatedSale = await SalesInvoiceModel.findById(result.saleId)
    .populate("branchId", "name")
    .populate("cashierId", "fullName")
    .lean();

  return {
    duplicate: false,
    collection: result.collection,
    sale: serializeSale(populatedSale, [], user.role),
  };
};

/**
 * Cancels or marks failed an unsettled delivery invoice, atomically restoring
 * all FEFO-allocated batch quantities with immutable DELIVERY_CANCEL_IN stock movements.
 */
export const cancelOrFailDelivery = async (
  saleId,
  { status = DeliveryStatusEnum.CANCELLED, reason },
  user,
  ip,
) => {
  const settings = await getTenantSettings(user.ownerId);
  const now = new Date();
  let notifyData = null;
  const resolvedLowStockMedicineIds = [];

  const updatedSaleId = await runInTransaction(async (session) => {
    const sale = await SalesInvoiceModel.findOne({
      _id: saleId,
      ownerId: user.ownerId,
    }).session(session);
    if (!sale) throw NotFoundException({ message: "Sales invoice not found" });
    await assertBranchAccess(user, sale.branchId, { requireActive: true });

    if (sale.invoiceType !== SaleInvoiceTypeEnum.DELIVERY) {
      throw BadRequestException({
        message: "This invoice is not a delivery invoice",
      });
    }
    if (!OPEN_DELIVERY_STATUSES.includes(sale.deliveryStatus)) {
      throw ConflictException({
        message: `Cannot cancel/fail delivery invoice in status "${sale.deliveryStatus}"`,
      });
    }
    if ((sale.paidMinor ?? 0) > 0) {
      throw BadRequestException({
        message:
          "Cannot cancel a delivery invoice that already has collected payments — process a sales return instead",
      });
    }

    const items = await SalesInvoiceItemModel.find({
      salesInvoiceId: sale._id,
    })
      .session(session)
      .lean();

    const movements = [];
    for (const item of items) {
      const stock = await PharmacyStockModel.findOne({
        ownerId: user.ownerId,
        branchId: sale.branchId,
        medicineId: item.medicineId,
      }).session(session);
      let running = stock?.availableQuantity ?? 0;

      for (const alloc of item.batchAllocations ?? []) {
        const batch = await StockBatchModel.findById(alloc.batchId).session(
          session,
        );
        if (batch) {
          batch.remainingQuantity =
            (batch.remainingQuantity ?? 0) + alloc.quantity;
          if (batch.status === BatchStatusEnum.DEPLETED) {
            batch.status =
              batch.expiryDate && new Date(batch.expiryDate) <= now
                ? BatchStatusEnum.EXPIRED
                : BatchStatusEnum.ACTIVE;
          }
          await batch.save({ session });
        }

        movements.push({
          ownerId: user.ownerId,
          branchId: sale.branchId,
          medicineId: item.medicineId,
          batchId: alloc.batchId,
          type: StockMovementTypeEnum.DELIVERY_CANCEL_IN,
          quantityDelta: alloc.quantity,
          unitCostMinor: item.unitCostMinor,
          totalCostMinor: alloc.quantity * item.unitCostMinor,
          balanceBefore: running,
          balanceAfter: running + alloc.quantity,
          referenceType: "sales_invoice",
          referenceId: sale._id,
          reason: `Delivery ${status} (${sale.invoiceNumber}): ${reason}`,
          performedBy: user._id,
        });
        running += alloc.quantity;
      }

      const refreshed = await refreshStockSummary({
        session,
        ownerId: user.ownerId,
        branchId: sale.branchId,
        medicineId: item.medicineId,
        timezone: settings.timezone,
      });
      if (
        refreshed &&
        refreshed.availableQuantity > refreshed.minStockThreshold
      ) {
        resolvedLowStockMedicineIds.push(item.medicineId);
      }
    }

    if (movements.length) {
      await StockMovementModel.create(movements, { session, ordered: true });
    }

    sale.status = SaleStatusEnum.CANCELLED;
    sale.deliveryStatus = status;
    sale.deliveryCancelledAt = now;
    sale.deliveryCancelReason = reason.trim();
    sale.unpaidMinor = 0;
    sale.deliveryTimeline.push({
      status,
      at: now,
      by: user._id,
      note: reason.trim(),
    });
    await sale.save({ session });

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: sale.branchId,
      action: ActivityActionEnum.DELIVERY_CANCELLED,
      entityType: "sales_invoice",
      entityId: sale._id,
      newValues: {
        invoiceNumber: sale.invoiceNumber,
        deliveryStatus: status,
        restoredItemsCount: items.length,
      },
      reason: reason.trim(),
      ip,
      session,
    });

    notifyData = {
      ownerId: user.ownerId,
      branchId: sale.branchId,
      type: NotificationTypeEnum.DELIVERY_EXCEPTION,
      preferenceKey: "deliveryAlerts",
      alertKey: `delivery_cancelled:${sale._id}`,
      title: `Delivery ${status === DeliveryStatusEnum.FAILED ? "Failed" : "Cancelled"} — ${sale.invoiceNumber}`,
      titleAr: `${status === DeliveryStatusEnum.FAILED ? "فشل توصيل" : "إلغاء توصيل"} — ${sale.invoiceNumber}`,
      message: `Delivery invoice ${sale.invoiceNumber} was marked ${status}. Stock restored atomically. Reason: ${reason.trim()}`,
      messageAr: `تم تحديث فاتورة التوصيل ${sale.invoiceNumber} إلى ${status === DeliveryStatusEnum.FAILED ? "فشل التوصيل" : "ملغي"} وإعادة المخزون تلقائياً. السبب: ${reason.trim()}`,
      severity: "warning",
      entityType: "sales_invoice",
      entityId: sale._id,
      actionUrl: "/owner/sales?tab=deliveries",
    };

    return sale._id;
  });

  if (notifyData) {
    await notifyOwner(notifyData);
  }
  for (const medId of resolvedLowStockMedicineIds) {
    await resolveLowStockAlert({
      ownerId: user.ownerId,
      branchId: notifyData.branchId,
      medicineId: medId,
    }).catch(() => {});
  }

  const populated = await SalesInvoiceModel.findById(updatedSaleId)
    .populate("branchId", "name")
    .populate("cashierId", "fullName")
    .lean();
  return serializeSale(populated, [], user.role);
};
