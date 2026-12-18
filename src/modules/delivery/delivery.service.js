import {
  ActivityActionEnum,
  CashDirectionEnum,
  CashTransactionTypeEnum,
  CustomerLedgerTypeEnum,
  DeliveryCollectionStatusEnum,
  DeliveryStatusEnum,
  FileCategoryEnum,
  NotificationTypeEnum,
  PaymentMethodEnum,
  ReturnConditionEnum,
  RoleEnum,
  SaleInvoiceTypeEnum,
  SalePaymentKindEnum,
  SalePaymentStatusEnum,
  SalePaymentSummaryEnum,
  SaleStatusEnum,
  ShiftStatusEnum,
  UserStatusEnum,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { compare } from "../../common/security/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { runInTransaction } from "../../common/services/db.transaction.js";
import { notifyOwner } from "../../common/services/notification.service.js";
import { isWhatsappEnabled } from "../../config.js";
import { dispatchDeliveryWhatsappNotification } from "../whatsapp/whatsapp.service.js";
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
  SalePaymentModel,
  SalesInvoiceItemModel,
  SalesInvoiceModel,
  ShiftModel,
  UserModel,
} from "../../DB/models/index.js";
import {
  allowedBranchFilter,
  assertBranchAccess,
} from "../../middleware/authorization.middleware.js";
import { savePrivateFile } from "../../middleware/uploadFiles.middleware.js";
import { formatMinor } from "../accounting/money.js";
import { serializeSale } from "../sale/sale.serializer.js";
import { createReturn } from "../sale/sale.service.js";

export const OPEN_COLLECTION_STATUSES = [
  DeliveryCollectionStatusEnum.PENDING_COLLECTION,
  DeliveryCollectionStatusEnum.PARTIALLY_COLLECTED,
  DeliveryCollectionStatusEnum.RECONCILIATION_REQUIRED,
];

export const OPEN_DELIVERY_STATUSES = [
  DeliveryStatusEnum.PREPARING,
  DeliveryStatusEnum.OUT_FOR_DELIVERY,
  DeliveryStatusEnum.DELIVERED,
  DeliveryStatusEnum.DELIVERED_AWAITING_COLLECTION,
  DeliveryStatusEnum.RETURNED_AWAITING_RECONCILIATION,
];

export const DELIVERY_TRANSITIONS = Object.freeze({
  [DeliveryStatusEnum.PREPARING]: [
    DeliveryStatusEnum.OUT_FOR_DELIVERY,
    DeliveryStatusEnum.DELIVERED,
    DeliveryStatusEnum.DELIVERED_AWAITING_COLLECTION,
    DeliveryStatusEnum.FAILED,
    DeliveryStatusEnum.PARTIALLY_RETURNED,
    DeliveryStatusEnum.RETURNED,
    DeliveryStatusEnum.CANCELLED,
  ],
  [DeliveryStatusEnum.OUT_FOR_DELIVERY]: [
    DeliveryStatusEnum.DELIVERED,
    DeliveryStatusEnum.DELIVERED_AWAITING_COLLECTION,
    DeliveryStatusEnum.RETURNED_AWAITING_RECONCILIATION,
    DeliveryStatusEnum.FAILED,
    DeliveryStatusEnum.PARTIALLY_RETURNED,
    DeliveryStatusEnum.RETURNED,
    DeliveryStatusEnum.CANCELLED,
  ],
  [DeliveryStatusEnum.DELIVERED]: [
    DeliveryStatusEnum.PARTIALLY_RETURNED,
    DeliveryStatusEnum.RETURNED,
    DeliveryStatusEnum.FAILED,
  ],
  [DeliveryStatusEnum.DELIVERED_AWAITING_COLLECTION]: [
    DeliveryStatusEnum.DELIVERED,
    DeliveryStatusEnum.RETURNED_AWAITING_RECONCILIATION,
    DeliveryStatusEnum.PARTIALLY_RETURNED,
    DeliveryStatusEnum.RETURNED,
    DeliveryStatusEnum.COMPLETED,
    DeliveryStatusEnum.CANCELLED,
    DeliveryStatusEnum.FAILED,
  ],
  [DeliveryStatusEnum.RETURNED_AWAITING_RECONCILIATION]: [
    DeliveryStatusEnum.DELIVERED,
    DeliveryStatusEnum.PARTIALLY_RETURNED,
    DeliveryStatusEnum.RETURNED,
    DeliveryStatusEnum.COMPLETED,
    DeliveryStatusEnum.CANCELLED,
    DeliveryStatusEnum.FAILED,
  ],
  [DeliveryStatusEnum.PARTIALLY_RETURNED]: [DeliveryStatusEnum.RETURNED],
  [DeliveryStatusEnum.FAILED]: [DeliveryStatusEnum.RETURNED],
  [DeliveryStatusEnum.RETURNED]: [],
  [DeliveryStatusEnum.COMPLETED]: [],
  [DeliveryStatusEnum.CANCELLED]: [],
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

/** Computes remaining collectible balance on a delivery invoice cleanly. */
export const computeRemainingCollectibleMinor = (sale) => {
  if (!sale) return 0;
  if (typeof sale.unpaidMinor === "number" && sale.unpaidMinor >= 0) {
    return Math.trunc(sale.unpaidMinor);
  }
  return Math.max(
    0,
    Math.trunc(sale.totalMinor ?? 0) -
      Math.trunc(sale.returnedValueMinor ?? 0) -
      Math.trunc(sale.creditAppliedMinor ?? 0) -
      Math.trunc(sale.paidMinor ?? 0) -
      Math.trunc(sale.settledUnpaidDebtMinor ?? 0),
  );
};

/** Derives canonical collectionStatus for both new and legacy delivery invoices. */
export const deriveCollectionStatus = (sale) => {
  if (!sale || sale.invoiceType !== SaleInvoiceTypeEnum.DELIVERY) return null;
  if (sale.collectionStatus) return sale.collectionStatus;
  if ((sale.deliveryRiderShortageMinor ?? 0) > 0) {
    return DeliveryCollectionStatusEnum.RECONCILIATION_REQUIRED;
  }
  const remaining = computeRemainingCollectibleMinor(sale);
  if (
    remaining === 0 &&
    (sale.deliveryStatus === DeliveryStatusEnum.COMPLETED ||
      sale.deliveryStatus === DeliveryStatusEnum.CANCELLED ||
      sale.deliveryStatus === DeliveryStatusEnum.RETURNED ||
      sale.status === SaleStatusEnum.COMPLETED ||
      sale.status === SaleStatusEnum.FULLY_RETURNED)
  ) {
    return DeliveryCollectionStatusEnum.FULLY_COLLECTED;
  }
  if ((sale.paidMinor ?? 0) > 0 && remaining > 0) {
    return DeliveryCollectionStatusEnum.PARTIALLY_COLLECTED;
  }
  return remaining === 0
    ? DeliveryCollectionStatusEnum.FULLY_COLLECTED
    : DeliveryCollectionStatusEnum.PENDING_COLLECTION;
};

/**
 * Pure delivery collection reconciliation calculator supporting:
 * 1. Exact full settlement -> FULLY_COLLECTED
 * 2. Partial payment (`shortfallResolution: "keep_pending"`) -> keeps remaining open (`PARTIALLY_COLLECTED` / `PENDING_COLLECTION`)
 * 3. Shortfall attributed to `customer_unpaid` -> transfers remainder to linked customer ledger
 * 4. Shortfall attributed to `rider_shortage` -> flags `RECONCILIATION_REQUIRED` + rider shortage amount
 * 5. Over-collection (`collected > expected`) -> requires mandatory reason AND Owner authorization
 */
export const computeDeliveryReconciliation = ({
  expectedAmountMinor,
  collectedAmountMinor,
  priorPaidMinor = 0,
  shortfallResolution = null,
  shortfallAttribution = null,
  discrepancyReason = null,
  hasCustomer = false,
  ownerAuthorized = true,
  currentDeliveryStatus = null,
}) => {
  const expected = Math.max(0, Math.trunc(expectedAmountMinor || 0));
  const collected = Math.max(0, Math.trunc(collectedAmountMinor || 0));
  const priorPaid = Math.max(0, Math.trunc(priorPaidMinor || 0));
  const reason =
    typeof discrepancyReason === "string" ? discrepancyReason.trim() : "";

  const effectiveResolution = shortfallResolution ?? shortfallAttribution ?? null;
  const shortfallMinor = collected < expected ? expected - collected : 0;
  const excessMinor = collected > expected ? collected - expected : 0;
  const isDiscrepancy = shortfallMinor > 0 || excessMinor > 0;

  if (shortfallMinor > 0) {
    if (reason.length < 3) {
      throw BadRequestException({
        message:
          "Discrepancy explanation (at least 3 characters) is required when collected amount is less than expected",
      });
    }
    if (
      effectiveResolution !== "keep_pending" &&
      effectiveResolution !== "customer_unpaid" &&
      effectiveResolution !== "rider_shortage"
    ) {
      throw BadRequestException({
        message:
          "Shortfall resolution is required: choose 'keep_pending', 'customer_unpaid', or 'rider_shortage'",
      });
    }
    if (effectiveResolution === "customer_unpaid" && !hasCustomer) {
      throw BadRequestException({
        message:
          "A customer must be linked to the invoice to record a shortfall as customer unpaid balance",
      });
    }
    if (effectiveResolution === "keep_pending" && collected <= 0) {
      throw BadRequestException({
        message:
          "Partial collection amount must be greater than zero when keeping the remaining balance pending",
      });
    }
  }

  if (excessMinor > 0) {
    if (reason.length < 3) {
      throw BadRequestException({
        message:
          "Discrepancy explanation (at least 3 characters) is required when collected amount exceeds expected amount",
      });
    }
    if (!ownerAuthorized) {
      throw ForbiddenException({
        message:
          "Over-collection exceeds the remaining invoice balance and requires Owner authorization",
      });
    }
  }

  const cumulativePaidMinor = priorPaid + collected;
  const customerDebtDeltaMinor =
    shortfallMinor > 0 && effectiveResolution === "customer_unpaid"
      ? shortfallMinor
      : 0;
  const riderShortageMinor =
    shortfallMinor > 0 && effectiveResolution === "rider_shortage"
      ? shortfallMinor
      : 0;

  const remainingUnpaidMinor =
    shortfallMinor > 0 && effectiveResolution === "keep_pending"
      ? shortfallMinor
      : customerDebtDeltaMinor;

  let resultingCollectionStatus = DeliveryCollectionStatusEnum.FULLY_COLLECTED;
  if (shortfallMinor > 0 && effectiveResolution === "keep_pending") {
    resultingCollectionStatus =
      cumulativePaidMinor > 0
        ? DeliveryCollectionStatusEnum.PARTIALLY_COLLECTED
        : DeliveryCollectionStatusEnum.PENDING_COLLECTION;
  } else if (shortfallMinor > 0 && effectiveResolution === "rider_shortage") {
    resultingCollectionStatus =
      DeliveryCollectionStatusEnum.RECONCILIATION_REQUIRED;
  }

  const resultingPaymentStatus =
    remainingUnpaidMinor === 0
      ? SalePaymentStatusEnum.PAID
      : cumulativePaidMinor > 0
        ? SalePaymentStatusEnum.PARTIAL
        : SalePaymentStatusEnum.UNPAID;

  // Keep delivery logistics decoupled from financial settlement when modern status is supplied.
  const resultingDeliveryStatus = currentDeliveryStatus
    ? currentDeliveryStatus === DeliveryStatusEnum.DELIVERED_AWAITING_COLLECTION ||
      currentDeliveryStatus === DeliveryStatusEnum.RETURNED_AWAITING_RECONCILIATION
      ? DeliveryStatusEnum.DELIVERED
      : currentDeliveryStatus
    : DeliveryStatusEnum.COMPLETED;

  const isFullySettled =
    resultingCollectionStatus === DeliveryCollectionStatusEnum.FULLY_COLLECTED;

  return {
    expectedAmountMinor: expected,
    collectedAmountMinor: collected,
    shortfallMinor,
    excessMinor,
    isDiscrepancy,
    shortfallResolution: shortfallMinor > 0 ? effectiveResolution : null,
    shortfallAttribution:
      shortfallMinor > 0 &&
      (effectiveResolution === "customer_unpaid" ||
        effectiveResolution === "rider_shortage")
        ? effectiveResolution
        : null,
    discrepancyReason: isDiscrepancy ? reason : null,
    customerDebtDeltaMinor,
    riderShortageMinor,
    remainingUnpaidMinor,
    resultingPaymentStatus,
    resultingCollectionStatus,
    resultingDeliveryStatus,
    resultingSaleStatus: isFullySettled
      ? SaleStatusEnum.COMPLETED
      : SaleStatusEnum.PENDING_DELIVERY,
    isFullySettled,
  };
};

const verifyOwnerAuthorization = async ({
  user,
  ownerApprover,
  ownerApproverEmail,
  ownerApproverPassword,
  session,
}) => {
  if (user.role === RoleEnum.OWNER) {
    return user._id;
  }
  const email = (ownerApprover?.email ?? ownerApproverEmail ?? "")
    .toLowerCase()
    .trim();
  const password = ownerApprover?.password ?? ownerApproverPassword ?? "";
  if (!email || !password) {
    return null;
  }
  const ownerDoc = await UserModel.findOne({
    _id: user.ownerId,
    email,
    role: RoleEnum.OWNER,
    status: UserStatusEnum.ACTIVE,
  })
    .select("+passwordHash")
    .session(session);
  if (!ownerDoc) return null;
  if (ownerDoc.lockedUntil && new Date(ownerDoc.lockedUntil) > new Date()) {
    return null;
  }
  const ok = await compare(password, ownerDoc.passwordHash);
  return ok ? ownerDoc._id : null;
};

/**
 * Builds an ObjectId-safe MongoDB `$match` filter for `SalesInvoiceModel.aggregate`.
 * Unlike `.find()`, Mongoose `.aggregate()` does NOT auto-cast string IDs to ObjectId.
 */
export const buildPendingDeliverySummaryMatch = ({ ownerId, branchScope }) => {
  const match = {
    ownerId: toObjectId(ownerId),
    invoiceType: SaleInvoiceTypeEnum.DELIVERY,
    $or: [
      { collectionStatus: { $in: OPEN_COLLECTION_STATUSES } },
      {
        collectionStatus: null,
        deliveryStatus: { $in: OPEN_DELIVERY_STATUSES },
      },
    ],
  };

  if (branchScope) {
    if (
      typeof branchScope === "object" &&
      Array.isArray(branchScope.$in)
    ) {
      match.branchId = { $in: branchScope.$in.map((id) => toObjectId(id)) };
    } else {
      match.branchId = toObjectId(branchScope);
    }
  }

  return match;
};

/** Lists Pending Delivery Invoices with rich filters and KPI summary. */
export const listPendingDeliveries = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["soldAt", "totalMinor", "unpaidMinor", "invoiceNumber", "deliveryStatus"],
    defaultSort: "soldAt:desc",
  });
  const filter = {
    ownerId: user.ownerId,
    invoiceType: SaleInvoiceTypeEnum.DELIVERY,
  };
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) filter.branchId = branchScope;

  if (query.deliveryStatus) {
    if (query.deliveryStatus === DeliveryStatusEnum.DELIVERED) {
      filter.deliveryStatus = {
        $in: [
          DeliveryStatusEnum.DELIVERED,
          DeliveryStatusEnum.DELIVERED_AWAITING_COLLECTION,
          DeliveryStatusEnum.RETURNED_AWAITING_RECONCILIATION,
        ],
      };
    } else {
      filter.deliveryStatus = query.deliveryStatus;
    }
  }

  if (query.collectionStatus) {
    if (query.collectionStatus === DeliveryCollectionStatusEnum.PENDING_COLLECTION) {
      filter.$and = [
        ...(filter.$and ?? []),
        {
          $or: [
            { collectionStatus: DeliveryCollectionStatusEnum.PENDING_COLLECTION },
            {
              collectionStatus: null,
              deliveryStatus: { $in: OPEN_DELIVERY_STATUSES },
              paidMinor: 0,
            },
          ],
        },
      ];
    } else {
      filter.collectionStatus = query.collectionStatus;
    }
  } else if (!query.includeSettled) {
    // Pending Delivery Invoices strictly lists invoices still awaiting financial reconciliation
    filter.$and = [
      ...(filter.$and ?? []),
      {
        $or: [
          { collectionStatus: { $in: OPEN_COLLECTION_STATUSES } },
          {
            collectionStatus: null,
            deliveryStatus: { $in: OPEN_DELIVERY_STATUSES },
          },
        ],
      },
    ];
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
    filter.$and = [
      ...(filter.$and ?? []),
      {
        $or: [
          { invoiceNumber: rx },
          { "customerSnapshot.name": rx },
          { "customerSnapshot.phone": rx },
          { deliveryPhone: rx },
          { deliveryAddress: rx },
          { "deliveryAssigneeSnapshot.fullName": rx },
          { "deliveryAssigneeSnapshot.companyName": rx },
        ],
      },
    ];
  }

  const openSummaryFilter = buildPendingDeliverySummaryMatch({
    ownerId: user.ownerId,
    branchScope,
  });

  const [rows, total, openSummaryAgg] = await Promise.all([
    SalesInvoiceModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate("cashierId", "fullName")
      .populate("dispatchedBy", "fullName")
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
          pendingCollectedMinor: { $sum: "$paidMinor" },
          reconciliationRequiredCount: {
            $sum: {
              $cond: [
                {
                  $eq: [
                    "$collectionStatus",
                    DeliveryCollectionStatusEnum.RECONCILIATION_REQUIRED,
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
    ]),
  ]);

  const invoiceIds = rows.map((r) => r._id);
  const collections = invoiceIds.length
    ? await DeliveryCollectionModel.find({
        ownerId: user.ownerId,
        salesInvoiceId: { $in: invoiceIds },
      })
        .sort({ reconciledAt: -1 })
        .populate("reconciledBy", "fullName")
        .populate("overCollectionApprovedBy", "fullName")
        .lean()
    : [];

  const collectionsByInvoice = new Map();
  const reversedIds = new Set(
    collections
      .filter((c) => c.reversesCollectionId)
      .map((c) => String(c.reversesCollectionId)),
  );
  for (const c of collections) {
    const k = String(c.salesInvoiceId);
    if (!collectionsByInvoice.has(k)) collectionsByInvoice.set(k, []);
    collectionsByInvoice.get(k).push({
      ...c,
      isReversed: reversedIds.has(String(c._id)),
    });
  }

  const openSummary = openSummaryAgg[0] ?? {
    pendingCount: 0,
    pendingExpectedMinor: 0,
    pendingTotalMinor: 0,
    pendingCollectedMinor: 0,
    reconciliationRequiredCount: 0,
  };

  return {
    count: rows.length,
    summary: {
      pendingCount: openSummary.pendingCount,
      pendingExpectedMinor: openSummary.pendingExpectedMinor,
      pendingTotalMinor: openSummary.pendingTotalMinor,
      pendingCollectedMinor: openSummary.pendingCollectedMinor,
      reconciliationRequiredCount: openSummary.reconciliationRequiredCount,
    },
    data: rows.map((r) => ({
      ...serializeSale(r, [], user.role),
      collectionStatus: deriveCollectionStatus(r),
      deliveryCollections: collectionsByInvoice.get(String(r._id)) ?? [],
    })),
    meta: buildMeta({ ...p, total }),
  };
};

/**
 * Atomically dispatches a preparing delivery order (`preparing -> out_for_delivery`).
 * Prevents duplicate dispatch via conditional atomic update and NEVER deducts stock twice.
 */
export const dispatchDelivery = async (
  saleId,
  { deliveryAssigneeId, note } = {},
  user,
  ip,
) => {
  const existing = await SalesInvoiceModel.findOne({
    _id: saleId,
    ownerId: user.ownerId,
  }).lean();
  if (!existing) throw NotFoundException({ message: "Sales invoice not found" });
  await assertBranchAccess(user, existing.branchId, { requireActive: true });

  if (existing.invoiceType !== SaleInvoiceTypeEnum.DELIVERY) {
    throw BadRequestException({
      message: "This invoice is not a delivery invoice",
    });
  }

  const setPatch = {
    deliveryStatus: DeliveryStatusEnum.OUT_FOR_DELIVERY,
    dispatchedAt: new Date(),
    dispatchedBy: user._id,
  };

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
    setPatch.deliveryAssigneeId = assignee._id;
    setPatch.deliveryAssigneeSnapshot = {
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

  // Atomic conditional guard prevents duplicate dispatch under concurrent clicks
  const updated = await SalesInvoiceModel.findOneAndUpdate(
    {
      _id: saleId,
      ownerId: user.ownerId,
      invoiceType: SaleInvoiceTypeEnum.DELIVERY,
      deliveryStatus: DeliveryStatusEnum.PREPARING,
      dispatchedAt: null,
    },
    {
      $set: setPatch,
      $push: {
        deliveryTimeline: {
          status: DeliveryStatusEnum.OUT_FOR_DELIVERY,
          at: setPatch.dispatchedAt,
          by: user._id,
          note: note?.trim() || "Order dispatched with courier",
        },
      },
    },
    { new: true },
  )
    .populate("branchId", "name")
    .populate("cashierId", "fullName")
    .populate("dispatchedBy", "fullName")
    .lean();

  if (!updated) {
    throw ConflictException({
      message: `Delivery invoice ${existing.invoiceNumber} has already been dispatched or cannot be dispatched from status "${existing.deliveryStatus}"`,
    });
  }

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: updated.branchId?._id ?? updated.branchId,
    action: ActivityActionEnum.DELIVERY_DISPATCHED,
    entityType: "sales_invoice",
    entityId: updated._id,
    oldValues: { deliveryStatus: existing.deliveryStatus },
    newValues: {
      deliveryStatus: DeliveryStatusEnum.OUT_FOR_DELIVERY,
      dispatchedAt: setPatch.dispatchedAt,
      deliveryAssigneeId: updated.deliveryAssigneeId,
    },
    reason: note,
    ip,
  });

  // TEMPORARILY DISABLED when WHATSAPP_ENABLED=false pending Meta Business Verification
  if (isWhatsappEnabled()) {
    setImmediate(async () => {
      try {
        const custId = updated.customerId?._id ?? updated.customerId ?? null;
        const customerDoc = custId
          ? await CustomerModel.findOne({ _id: custId, ownerId: user.ownerId })
              .select("_id name phone whatsappOptOut")
              .lean()
          : null;
        await dispatchDeliveryWhatsappNotification({
          ownerId: user.ownerId,
          sale: updated,
          customer: customerDoc,
          deliveryStatus: DeliveryStatusEnum.OUT_FOR_DELIVERY,
        });
      } catch {
        /* non-blocking */
      }
    });
  }

  return serializeSale(updated, [], user.role);
};

/**
 * Updates physical delivery logistics status ONLY.
 * NEVER marks financial collection complete — delivered orders remain pending collection until reconciled.
 */
export const updateDeliveryStatus = async (
  saleId,
  { deliveryStatus, deliveryAssigneeId, note },
  user,
  ip,
) => {
  if (deliveryStatus === DeliveryStatusEnum.OUT_FOR_DELIVERY) {
    const check = await SalesInvoiceModel.findOne({
      _id: saleId,
      ownerId: user.ownerId,
    })
      .select("deliveryStatus dispatchedAt")
      .lean();
    if (
      check &&
      check.deliveryStatus === DeliveryStatusEnum.PREPARING &&
      !check.dispatchedAt
    ) {
      return dispatchDelivery(saleId, { deliveryAssigneeId, note }, user, ip);
    }
  }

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

  const normalizedNext =
    deliveryStatus === DeliveryStatusEnum.DELIVERED_AWAITING_COLLECTION
      ? DeliveryStatusEnum.DELIVERED
      : deliveryStatus;

  assertValidDeliveryTransition(sale.deliveryStatus, normalizedNext);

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

  sale.deliveryStatus = normalizedNext;
  if (normalizedNext === DeliveryStatusEnum.FAILED) {
    // Failed deliveries require inspection/return or refund reconciliation
    if (deriveCollectionStatus(sale) !== DeliveryCollectionStatusEnum.FULLY_COLLECTED) {
      sale.collectionStatus = DeliveryCollectionStatusEnum.RECONCILIATION_REQUIRED;
    }
  }
  sale.deliveryTimeline.push({
    status: normalizedNext,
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
      deliveryStatus: normalizedNext,
      deliveryAssigneeId: sale.deliveryAssigneeId,
    },
    reason: note,
    ip,
  });

  const populated = await SalesInvoiceModel.findById(sale._id)
    .populate("branchId", "name")
    .populate("cashierId", "fullName")
    .populate("dispatchedBy", "fullName")
    .lean();

  // TEMPORARILY DISABLED when WHATSAPP_ENABLED=false pending Meta Business Verification
  if (isWhatsappEnabled()) {
    setImmediate(async () => {
      try {
        const custId = populated?.customerId?._id ?? populated?.customerId ?? null;
        const customerDoc = custId
          ? await CustomerModel.findOne({ _id: custId, ownerId: user.ownerId })
              .select("_id name phone whatsappOptOut")
              .lean()
          : null;
        await dispatchDeliveryWhatsappNotification({
          ownerId: user.ownerId,
          sale: populated,
          customer: customerDoc,
          deliveryStatus: normalizedNext,
        });
      } catch {
        /* non-blocking */
      }
    });
  }

  return serializeSale(populated, [], user.role);
};

/**
 * Records an immutable courier collection / partial collection / reconciliation entry.
 * Supports multiple attempts against the same invoice, strict Cash vs. Non-Cash ledger separation,
 * Owner authorization for over-collection, and optimistic concurrency locking.
 */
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
        .populate("dispatchedBy", "fullName")
        .lean();
      return {
        duplicate: true,
        collection: existing,
        sale: serializeSale(existingSale, [], user.role),
      };
    }
  }

  const now = new Date();
  const collectedAt = input.collectedAt ? new Date(input.collectedAt) : now;
  if (Number.isNaN(collectedAt.getTime())) {
    throw BadRequestException({ message: "Invalid collection date/time" });
  }
  if (collectedAt.getTime() > now.getTime() + 10 * 60 * 1000) {
    throw BadRequestException({
      message: "Collection date/time cannot be in the future",
    });
  }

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

    const currentCollectionStatus = deriveCollectionStatus(sale);
    if (
      currentCollectionStatus === DeliveryCollectionStatusEnum.FULLY_COLLECTED &&
      computeRemainingCollectibleMinor(sale) === 0
    ) {
      throw ConflictException({
        message: "Delivery invoice is already fully collected",
      });
    }
    if (
      sale.deliveryStatus === DeliveryStatusEnum.CANCELLED ||
      sale.deliveryStatus === DeliveryStatusEnum.RETURNED
    ) {
      throw ConflictException({
        message: `Cannot collect payment on a delivery invoice with status "${sale.deliveryStatus}"`,
      });
    }

    const prevPaidMinor = sale.paidMinor ?? 0;
    const prevUnpaidMinor = computeRemainingCollectibleMinor(sale);
    const expectedAmountMinor = prevUnpaidMinor;

    // Verify Owner authorization when over-collection is attempted
    let overCollectionApprovedBy = null;
    const isOverCollection = input.collectedAmountMinor > expectedAmountMinor;
    if (isOverCollection) {
      overCollectionApprovedBy = await verifyOwnerAuthorization({
        user,
        ownerApprover: input.ownerApprover,
        ownerApproverEmail: input.ownerApproverEmail,
        ownerApproverPassword: input.ownerApproverPassword,
        session,
      });
    }

    const calc = computeDeliveryReconciliation({
      expectedAmountMinor,
      collectedAmountMinor: input.collectedAmountMinor,
      priorPaidMinor: prevPaidMinor,
      shortfallResolution: input.shortfallResolution ?? null,
      shortfallAttribution: input.shortfallAttribution ?? null,
      discrepancyReason: input.discrepancyReason ?? null,
      hasCustomer: Boolean(sale.customerId),
      ownerAuthorized: !isOverCollection || Boolean(overCollectionApprovedBy),
      currentDeliveryStatus: sale.deliveryStatus,
    });

    const method = input.paymentMethod ?? PaymentMethodEnum.CASH;
    let activeShiftId = null;

    if (calc.collectedAmountMinor > 0) {
      const shift = await ShiftModel.findOne({
        ownerId: user.ownerId,
        branchId: sale.branchId,
        status: ShiftStatusEnum.OPEN,
      }).session(session);

      if (method === PaymentMethodEnum.CASH) {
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

        // STRICT CASH DRAWER ISOLATION: Only Cash enters CashTransactionModel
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
      } else if (shift) {
        // Non-cash (Wallet / Bank Transfer / Visa) NEVER increases physical cash drawer
        activeShiftId = shift._id;
        const incField =
          method === PaymentMethodEnum.WALLET
            ? "walletCollectionsTotalMinor"
            : method === PaymentMethodEnum.BANK_TRANSFER
              ? "bankTransferCollectionsTotalMinor"
              : "visaCollectionsTotalMinor";
        await ShiftModel.updateOne(
          { _id: shift._id },
          { $inc: { [incField]: calc.collectedAmountMinor } },
          { session },
        );
      }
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

    // Prepare updated payments array on invoice
    const nextPayments = (sale.payments ?? []).map((p) => ({
      paymentMethod: p.paymentMethod,
      amountMinor: p.amountMinor,
      referenceNumber: p.referenceNumber ?? null,
    }));
    if (calc.collectedAmountMinor > 0) {
      const existingLine = nextPayments.find((p) => p.paymentMethod === method);
      if (existingLine) {
        existingLine.amountMinor += calc.collectedAmountMinor;
      } else {
        nextPayments.push({
          paymentMethod: method,
          amountMinor: calc.collectedAmountMinor,
          referenceNumber: input.referenceNumber?.trim() || null,
        });
      }
    }
    const distinctMethods = new Set(nextPayments.map((p) => p.paymentMethod));
    const nextPaymentSummary =
      distinctMethods.size > 1
        ? SalePaymentSummaryEnum.MIXED
        : distinctMethods.size === 1
          ? [...distinctMethods][0]
          : SalePaymentSummaryEnum.UNPAID;

    const nextPaidMinor = prevPaidMinor + calc.collectedAmountMinor;
    const nextCashReceivedMinor =
      (sale.cashReceivedMinor ?? 0) +
      (method === PaymentMethodEnum.CASH ? calc.collectedAmountMinor : 0);
    const nextSettledDebtMinor =
      (sale.settledUnpaidDebtMinor ?? 0) + calc.customerDebtDeltaMinor;
    const nextRiderShortageMinor =
      (sale.deliveryRiderShortageMinor ?? 0) + calc.riderShortageMinor;

    // Optimistic concurrency guard: ensures no concurrent collection mutated balances mid-flight
    const lockedSale = await SalesInvoiceModel.findOneAndUpdate(
      {
        _id: sale._id,
        ownerId: user.ownerId,
        paidMinor: prevPaidMinor,
        unpaidMinor: prevUnpaidMinor,
        collectionStatus: { $ne: DeliveryCollectionStatusEnum.FULLY_COLLECTED },
      },
      {
        $set: {
          payments: nextPayments,
          paymentMethod: nextPaymentSummary,
          paidMinor: nextPaidMinor,
          cashReceivedMinor: nextCashReceivedMinor,
          unpaidMinor: calc.remainingUnpaidMinor,
          settledUnpaidDebtMinor: nextSettledDebtMinor,
          paymentStatus: calc.resultingPaymentStatus,
          collectionStatus: calc.resultingCollectionStatus,
          deliveryStatus: calc.resultingDeliveryStatus,
          status: calc.resultingSaleStatus,
          deliverySettledAt: calc.isFullySettled ? now : sale.deliverySettledAt,
          deliveryShortfallAttribution:
            calc.shortfallAttribution ?? sale.deliveryShortfallAttribution,
          deliveryRiderShortageMinor: nextRiderShortageMinor,
        },
        $push: {
          deliveryTimeline: {
            status: calc.resultingCollectionStatus,
            at: now,
            by: user._id,
            note:
              calc.discrepancyReason ||
              input.notes?.trim() ||
              `Collected ${formatMinor(calc.collectedAmountMinor)} (${method}) — remaining ${formatMinor(calc.remainingUnpaidMinor)}`,
          },
        },
      },
      { new: true, session },
    );

    if (!lockedSale) {
      throw ConflictException({
        message:
          "Invoice balance changed due to a concurrent update — please refresh and try again",
      });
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
          entryType: "collection",
          expectedAmountMinor: calc.expectedAmountMinor,
          remainingBeforeMinor: prevUnpaidMinor,
          collectedAmountMinor: calc.collectedAmountMinor,
          remainingAfterMinor: calc.remainingUnpaidMinor,
          shortfallMinor: calc.shortfallMinor,
          excessMinor: calc.excessMinor,
          shortfallResolution: calc.shortfallResolution,
          shortfallAttribution: calc.shortfallAttribution,
          discrepancyReason: calc.discrepancyReason,
          overCollectionApprovedBy,
          paymentMethod: method,
          referenceNumber: input.referenceNumber?.trim() || null,
          receiptFileId,
          notes: input.notes?.trim() || null,
          reconciledBy: user._id,
          collectedAt,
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
            notes:
              input.notes?.trim() ||
              `Delivery collection for ${sale.invoiceNumber}`,
            recordedBy: user._id,
            recordedAt: now,
            idempotencyKey: input.idempotencyKey
              ? `dc:${input.idempotencyKey}`
              : null,
          },
        ],
        { session },
      );
    }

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

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: sale.branchId,
      action:
        calc.excessMinor > 0
          ? ActivityActionEnum.DELIVERY_OVERCOLLECTION_APPROVED
          : ActivityActionEnum.DELIVERY_CASH_COLLECTED,
      entityType: "delivery_collection",
      entityId: collection._id,
      newValues: {
        salesInvoiceId: sale._id,
        invoiceNumber: sale.invoiceNumber,
        expectedAmountMinor: calc.expectedAmountMinor,
        collectedAmountMinor: calc.collectedAmountMinor,
        remainingAfterMinor: calc.remainingUnpaidMinor,
        shortfallMinor: calc.shortfallMinor,
        excessMinor: calc.excessMinor,
        shortfallResolution: calc.shortfallResolution,
        collectionStatus: calc.resultingCollectionStatus,
        paymentMethod: method,
        collectedAt,
        overCollectionApprovedBy,
      },
      reason: calc.discrepancyReason || input.notes,
      ip,
      session,
    });

    if (
      calc.excessMinor > 0 ||
      calc.riderShortageMinor > 0 ||
      calc.customerDebtDeltaMinor > 0
    ) {
      notificationPayload = {
        ownerId: user.ownerId,
        branchId: sale.branchId,
        type: NotificationTypeEnum.DELIVERY_EXCEPTION,
        preferenceKey: "deliveryAlerts",
        alertKey: `delivery_discrepancy:${sale._id}:${collection._id}`,
        title: `Delivery Collection Discrepancy — ${sale.invoiceNumber}`,
        titleAr: `فرق تحصيل توصيل — ${sale.invoiceNumber}`,
        message: `Expected ${formatMinor(calc.expectedAmountMinor)}, collected ${formatMinor(calc.collectedAmountMinor)} (${method}). Reason: ${calc.discrepancyReason}`,
        messageAr: `المتوقع ${formatMinor(calc.expectedAmountMinor)}، المحصّل ${formatMinor(calc.collectedAmountMinor)} (${method}). السبب: ${calc.discrepancyReason}`,
        severity: calc.riderShortageMinor > 0 ? "critical" : "warning",
        entityType: "sales_invoice",
        entityId: sale._id,
        actionUrl: "/owner/pending-deliveries",
        metadata: {
          invoiceNumber: sale.invoiceNumber,
          expectedAmountMinor: calc.expectedAmountMinor,
          collectedAmountMinor: calc.collectedAmountMinor,
          shortfallMinor: calc.shortfallMinor,
          excessMinor: calc.excessMinor,
          shortfallResolution: calc.shortfallResolution,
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
    .populate("dispatchedBy", "fullName")
    .lean();

  return {
    duplicate: false,
    collection: result.collection,
    sale: serializeSale(populatedSale, [], user.role),
  };
};

/**
 * Audited reversal of an immutable delivery collection entry (Owner-only).
 * Never mutates or deletes financial records — writes compensating reversal entries
 * across DeliveryCollection, SalePayment, and CashTransaction (if Cash) and restores
 * remaining collectible balance on the original invoice.
 */
export const reverseDeliveryCollection = async (
  saleId,
  collectionId,
  { reason, idempotencyKey },
  user,
  ip,
) => {
  if (user.role !== RoleEnum.OWNER) {
    throw ForbiddenException({
      message: "Only the Pharmacy Owner can reverse a recorded delivery collection",
    });
  }

  const now = new Date();
  const result = await runInTransaction(async (session) => {
    const orig = await DeliveryCollectionModel.findOne({
      _id: collectionId,
      salesInvoiceId: saleId,
      ownerId: user.ownerId,
      entryType: "collection",
    })
      .session(session)
      .lean();
    if (!orig) {
      throw NotFoundException({ message: "Delivery collection record not found" });
    }

    const alreadyReversed = await DeliveryCollectionModel.findOne({
      ownerId: user.ownerId,
      reversesCollectionId: orig._id,
    })
      .session(session)
      .lean();
    if (alreadyReversed) {
      throw ConflictException({
        message: "This delivery collection has already been reversed",
      });
    }

    const sale = await SalesInvoiceModel.findOne({
      _id: saleId,
      ownerId: user.ownerId,
    }).session(session);
    if (!sale) throw NotFoundException({ message: "Sales invoice not found" });
    await assertBranchAccess(user, sale.branchId, { requireActive: true });

    const amountMinor = orig.collectedAmountMinor;
    const method = orig.paymentMethod;
    let activeShiftId = null;

    if (amountMinor > 0) {
      const shift = await ShiftModel.findOne({
        ownerId: user.ownerId,
        branchId: sale.branchId,
        status: ShiftStatusEnum.OPEN,
      }).session(session);

      if (method === PaymentMethodEnum.CASH) {
        if (!shift) {
          throw BadRequestException({
            message:
              "An open shift on this branch is required to reverse a cash delivery collection",
          });
        }
        activeShiftId = shift._id;
        await ShiftModel.updateOne(
          { _id: shift._id },
          { $inc: { cashCollectionsTotalMinor: -amountMinor } },
          { session },
        );
        await CashTransactionModel.create(
          [
            {
              ownerId: user.ownerId,
              branchId: sale.branchId,
              shiftId: shift._id,
              type: CashTransactionTypeEnum.DELIVERY_COLLECTION_REVERSAL,
              direction: CashDirectionEnum.OUT,
              paymentMethod: PaymentMethodEnum.CASH,
              amountMinor,
              referenceType: "delivery_collection",
              referenceId: orig._id,
              description: `Reversal of delivery cash collection for ${sale.invoiceNumber}: ${reason}`,
              performedBy: user._id,
            },
          ],
          { session },
        );
      } else if (shift) {
        activeShiftId = shift._id;
        const incField =
          method === PaymentMethodEnum.WALLET
            ? "walletCollectionsTotalMinor"
            : method === PaymentMethodEnum.BANK_TRANSFER
              ? "bankTransferCollectionsTotalMinor"
              : "visaCollectionsTotalMinor";
        await ShiftModel.updateOne(
          { _id: shift._id },
          { $inc: { [incField]: -amountMinor } },
          { session },
        );
      }

      await SalePaymentModel.create(
        [
          {
            ownerId: user.ownerId,
            branchId: sale.branchId,
            shiftId: activeShiftId,
            salesInvoiceId: sale._id,
            customerId: sale.customerId ?? null,
            kind: SalePaymentKindEnum.DELIVERY_COLLECTION_REVERSAL,
            direction: "out",
            paymentMethod: method,
            amountMinor,
            referenceNumber: orig.referenceNumber ?? null,
            notes: `Reversal of delivery collection: ${reason}`,
            recordedBy: user._id,
            recordedAt: now,
            idempotencyKey: idempotencyKey ? `dcr:${idempotencyKey}` : null,
          },
        ],
        { session },
      );
    }

    const prevPaidMinor = sale.paidMinor ?? 0;
    const prevUnpaidMinor = computeRemainingCollectibleMinor(sale);
    const nextPaidMinor = Math.max(0, prevPaidMinor - amountMinor);
    const collectibleCap = Math.max(
      0,
      sale.totalMinor -
        (sale.returnedValueMinor ?? 0) -
        (sale.creditAppliedMinor ?? 0) -
        (sale.settledUnpaidDebtMinor ?? 0),
    );
    const nextUnpaidMinor = Math.max(0, collectibleCap - nextPaidMinor);
    const nextCollectionStatus =
      nextUnpaidMinor === 0
        ? DeliveryCollectionStatusEnum.FULLY_COLLECTED
        : nextPaidMinor > 0
          ? DeliveryCollectionStatusEnum.PARTIALLY_COLLECTED
          : DeliveryCollectionStatusEnum.PENDING_COLLECTION;

    const nextPaymentStatus =
      nextUnpaidMinor === 0
        ? SalePaymentStatusEnum.PAID
        : nextPaidMinor > 0
          ? SalePaymentStatusEnum.PARTIAL
          : SalePaymentStatusEnum.UNPAID;

    // Recompute payment lines cleanly
    const nextPayments = [];
    let deducted = amountMinor;
    for (const line of sale.payments ?? []) {
      if (line.paymentMethod === method && deducted > 0) {
        const rem = line.amountMinor - deducted;
        deducted = Math.max(0, deducted - line.amountMinor);
        if (rem > 0) {
          nextPayments.push({
            paymentMethod: line.paymentMethod,
            amountMinor: rem,
            referenceNumber: line.referenceNumber ?? null,
          });
        }
      } else {
        nextPayments.push({
          paymentMethod: line.paymentMethod,
          amountMinor: line.amountMinor,
          referenceNumber: line.referenceNumber ?? null,
        });
      }
    }
    const distinctMethods = new Set(nextPayments.map((p) => p.paymentMethod));
    const nextPaymentSummary =
      distinctMethods.size > 1
        ? SalePaymentSummaryEnum.MIXED
        : distinctMethods.size === 1
          ? [...distinctMethods][0]
          : SalePaymentSummaryEnum.UNPAID;

    sale.payments = nextPayments;
    sale.paymentMethod = nextPaymentSummary;
    sale.paidMinor = nextPaidMinor;
    if (method === PaymentMethodEnum.CASH) {
      sale.cashReceivedMinor = Math.max(
        0,
        (sale.cashReceivedMinor ?? 0) - amountMinor,
      );
    }
    sale.unpaidMinor = nextUnpaidMinor;
    sale.paymentStatus = nextPaymentStatus;
    sale.collectionStatus = nextCollectionStatus;
    sale.status =
      nextCollectionStatus === DeliveryCollectionStatusEnum.FULLY_COLLECTED
        ? SaleStatusEnum.COMPLETED
        : SaleStatusEnum.PENDING_DELIVERY;
    if (nextUnpaidMinor > 0) {
      sale.deliverySettledAt = null;
    }
    if (orig.shortfallAttribution === "rider_shortage") {
      sale.deliveryRiderShortageMinor = Math.max(
        0,
        (sale.deliveryRiderShortageMinor ?? 0) - (orig.shortfallMinor ?? 0),
      );
    }
    if (
      orig.shortfallAttribution === "customer_unpaid" &&
      (orig.shortfallMinor ?? 0) > 0
    ) {
      const debtRevMinor = orig.shortfallMinor;
      sale.settledUnpaidDebtMinor = Math.max(
        0,
        (sale.settledUnpaidDebtMinor ?? 0) - debtRevMinor,
      );
      if (sale.customerId) {
        const custAfter = await CustomerModel.findOneAndUpdate(
          { _id: sale.customerId, ownerId: user.ownerId },
          { $inc: { balanceMinor: debtRevMinor } },
          { new: true, session },
        ).lean();
        if (custAfter) {
          await CustomerLedgerModel.create(
            [
              {
                ownerId: user.ownerId,
                branchId: sale.branchId,
                customerId: sale.customerId,
                type: CustomerLedgerTypeEnum.MANUAL_ADJUSTMENT,
                amountMinor: debtRevMinor,
                balanceAfterMinor: custAfter.balanceMinor,
                referenceType: "delivery_collection_reversal",
                referenceId: orig._id,
                note: `Reversed delivery unpaid shortfall on ${sale.invoiceNumber}: ${reason}`,
                performedBy: user._id,
              },
            ],
            { session },
          );
        }
      }
    }
    sale.deliveryTimeline.push({
      status: "collection_reversed",
      at: now,
      by: user._id,
      note: `Reversed ${formatMinor(amountMinor)} (${method}): ${reason}`,
    });
    await sale.save({ session });

    const [reversalDoc] = await DeliveryCollectionModel.create(
      [
        {
          ownerId: user.ownerId,
          branchId: sale.branchId,
          salesInvoiceId: sale._id,
          shiftId: activeShiftId,
          deliveryAssigneeId: sale.deliveryAssigneeId ?? null,
          deliveryAssigneeSnapshot: orig.deliveryAssigneeSnapshot ?? null,
          entryType: "reversal",
          reversesCollectionId: orig._id,
          expectedAmountMinor: orig.expectedAmountMinor,
          remainingBeforeMinor: prevUnpaidMinor,
          collectedAmountMinor: amountMinor,
          remainingAfterMinor: nextUnpaidMinor,
          paymentMethod: method,
          referenceNumber: orig.referenceNumber ?? null,
          discrepancyReason: reason,
          notes: `Reversal of collection ${orig._id}`,
          reconciledBy: user._id,
          collectedAt: now,
          reconciledAt: now,
          idempotencyKey: idempotencyKey || null,
        },
      ],
      { session },
    );

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: sale.branchId,
      action: ActivityActionEnum.DELIVERY_COLLECTION_REVERSED,
      entityType: "delivery_collection",
      entityId: reversalDoc._id,
      oldValues: {
        reversedCollectionId: orig._id,
        paidMinor: prevPaidMinor,
        unpaidMinor: prevUnpaidMinor,
      },
      newValues: {
        paidMinor: nextPaidMinor,
        unpaidMinor: nextUnpaidMinor,
        collectionStatus: nextCollectionStatus,
      },
      reason,
      ip,
      session,
    });

    return { reversal: reversalDoc.toObject(), saleId: sale._id };
  });

  const populatedSale = await SalesInvoiceModel.findById(result.saleId)
    .populate("branchId", "name")
    .populate("cashierId", "fullName")
    .populate("dispatchedBy", "fullName")
    .lean();

  return {
    reversal: result.reversal,
    sale: serializeSale(populatedSale, [], user.role),
  };
};

/**
 * Handles failed or customer-refused delivery orders using the existing Sales Return +
 * Quarantine Inspection workflow:
 * - Preserves original invoice and full audit trail.
 * - NEVER restores stock directly to sellable inventory without inspection (`condition: "quarantined"`).
 * - Offsets unpaid balance first so unpaid failed deliveries issue ZERO bogus cash refunds,
 *   while any already-collected amounts are properly refunded via SalesReturn.
 */
export const failOrReturnDelivery = async (
  saleId,
  {
    outcome = DeliveryStatusEnum.FAILED,
    reason,
    items,
    refundPaymentMethod,
    refundToCustomerCreditMinor = 0,
    idempotencyKey,
  },
  user,
  ip,
) => {
  const sale = await SalesInvoiceModel.findOne({
    _id: saleId,
    ownerId: user.ownerId,
  }).lean();
  if (!sale) throw NotFoundException({ message: "Sales invoice not found" });
  await assertBranchAccess(user, sale.branchId, { requireActive: true });

  if (sale.invoiceType !== SaleInvoiceTypeEnum.DELIVERY) {
    throw BadRequestException({
      message: "This invoice is not a delivery invoice",
    });
  }

  const saleItems = await SalesInvoiceItemModel.find({
    salesInvoiceId: sale._id,
    ownerId: user.ownerId,
  }).lean();

  // Default to returning all remaining unreturned items into QUARANTINED inspection
  const returnItemsPayload =
    Array.isArray(items) && items.length > 0
      ? items.map((it) => ({
          salesInvoiceItemId: it.salesInvoiceItemId,
          quantity: it.quantity,
          returnUnit: it.returnUnit,
          returnUnitQuantity: it.returnUnitQuantity,
          condition: ReturnConditionEnum.QUARANTINED,
        }))
      : saleItems
          .map((si) => {
            const rem = Math.max(0, (si.quantity ?? 0) - (si.returnedQuantity ?? 0));
            if (rem <= 0) return null;
            return {
              salesInvoiceItemId: String(si._id),
              quantity: rem,
              condition: ReturnConditionEnum.QUARANTINED,
            };
          })
          .filter(Boolean);

  if (returnItemsPayload.length === 0) {
    throw BadRequestException({
      message: "All items on this delivery invoice have already been returned",
    });
  }

  // Delegate to existing atomic createReturn with condition: "quarantined"
  // (Zero direct restock! Items enter ReturnInspectionModel pending pharmacist inspection.)
  const salesReturn = await createReturn(
    {
      salesInvoiceId: String(sale._id),
      items: returnItemsPayload,
      paymentMethod: refundPaymentMethod,
      refundToCustomerCreditMinor,
      reason: `Delivery ${outcome}: ${reason}`,
      idempotencyKey,
      isDeliveryFailureReturn: true,
    },
    user,
    ip,
  );

  // Update delivery logistics status & audit timeline while preserving the invoice
  const refreshedItems = await SalesInvoiceItemModel.find({
    salesInvoiceId: sale._id,
    ownerId: user.ownerId,
  }).lean();
  const allReturned = refreshedItems.every(
    (it) => (it.returnedQuantity ?? 0) >= (it.quantity ?? 0),
  );

  const nextDeliveryStatus = allReturned
    ? outcome === DeliveryStatusEnum.FAILED
      ? DeliveryStatusEnum.FAILED
      : DeliveryStatusEnum.RETURNED
    : DeliveryStatusEnum.PARTIALLY_RETURNED;

  const updatedSale = await SalesInvoiceModel.findByIdAndUpdate(
    sale._id,
    {
      $set: {
        deliveryStatus: nextDeliveryStatus,
        deliveryCancelReason: reason,
        ...(allReturned ? { deliveryCancelledAt: new Date() } : {}),
      },
      $push: {
        deliveryTimeline: {
          status: nextDeliveryStatus,
          at: new Date(),
          by: user._id,
          note: `${reason} (Return ${salesReturn.returnNumber} — quarantined pending inspection)`,
        },
      },
    },
    { new: true },
  )
    .populate("branchId", "name")
    .populate("cashierId", "fullName")
    .populate("dispatchedBy", "fullName")
    .lean();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: sale.branchId,
    action: ActivityActionEnum.DELIVERY_FAILED_RETURNED,
    entityType: "sales_invoice",
    entityId: sale._id,
    oldValues: { deliveryStatus: sale.deliveryStatus },
    newValues: {
      deliveryStatus: nextDeliveryStatus,
      salesReturnId: salesReturn._id,
      returnNumber: salesReturn.returnNumber,
      quarantinedForInspection: true,
    },
    reason,
    ip,
  });

  await notifyOwner({
    ownerId: user.ownerId,
    branchId: sale.branchId,
    type: NotificationTypeEnum.DELIVERY_EXCEPTION,
    preferenceKey: "deliveryAlerts",
    alertKey: `delivery_failed_return:${sale._id}:${salesReturn._id}`,
    title: `Delivery ${nextDeliveryStatus} — ${sale.invoiceNumber}`,
    titleAr: `فشل/مرتجع توصيل — ${sale.invoiceNumber}`,
    message: `Items returned under ${salesReturn.returnNumber} and placed in quarantine pending inspection. Reason: ${reason}`,
    messageAr: `تم تسجيل مرتجع ${salesReturn.returnNumber} وإرسال الأصناف للفحص قبل إعادتها للمخزون. السبب: ${reason}`,
    severity: "warning",
    entityType: "sales_invoice",
    entityId: sale._id,
    actionUrl: "/owner/pending-deliveries",
  });

  return {
    sale: serializeSale(updatedSale, [], user.role),
    salesReturn,
  };
};

/**
 * Backward-compatible wrapper for POST /sales/:id/delivery-cancel:
 * Routes through `failOrReturnDelivery` (quarantined Sales Return — NEVER auto-restocks without inspection!).
 */
export const cancelOrFailDelivery = async (
  saleId,
  { status = DeliveryStatusEnum.FAILED, reason },
  user,
  ip,
) => {
  const outcome =
    status === DeliveryStatusEnum.CANCELLED
      ? DeliveryStatusEnum.RETURNED
      : DeliveryStatusEnum.FAILED;
  const { sale } = await failOrReturnDelivery(
    saleId,
    { outcome, reason },
    user,
    ip,
  );
  return sale;
};
