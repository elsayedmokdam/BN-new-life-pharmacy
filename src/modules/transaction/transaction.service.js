import {
  CustomerLedgerModel,
  DailyClosingModel,
  DeliveryCollectionModel,
  PurchaseInvoiceModel,
  PurchaseReturnModel,
  SalePaymentModel,
  SalesInvoiceModel,
  SalesReturnModel,
  ShiftHandoverModel,
  StockTransferModel,
} from "../../DB/models/index.js";
import { getSale } from "../sale/sale.service.js";

/**
 * Pure descriptor mapping each idempotent transaction type to its model,
 * strictly scoped to the authenticated tenant (`ownerId`) and actor (`user._id`)
 * matching the existing unique partial idempotencyKey indexes.
 */
export function buildTransactionStatusDescriptor({
  type,
  idempotencyKey,
  user,
}) {
  const key = String(idempotencyKey ?? "").trim();
  const ownerId = user.ownerId;
  const userId = user._id;

  switch (type) {
    case "sale":
      return {
        model: SalesInvoiceModel,
        filter: { ownerId, cashierId: userId, idempotencyKey: key },
        select: "_id invoiceNumber status totalMinor soldAt createdAt",
        referenceField: "invoiceNumber",
      };
    case "purchase":
      return {
        model: PurchaseInvoiceModel,
        filter: { ownerId, createdBy: userId, idempotencyKey: key },
        select: "_id invoiceNumber status totalMinor createdAt",
        referenceField: "invoiceNumber",
      };
    case "sales_return":
      return {
        model: SalesReturnModel,
        filter: { ownerId, processedBy: userId, idempotencyKey: key },
        select: "_id returnNumber totalRefundMinor returnedAt createdAt",
        referenceField: "returnNumber",
      };
    case "purchase_return":
      return {
        model: PurchaseReturnModel,
        filter: { ownerId, createdBy: userId, idempotencyKey: key },
        select: "_id returnNumber status totalMinor createdAt",
        referenceField: "returnNumber",
      };
    case "customer_collection":
      return {
        model: SalePaymentModel,
        filter: { ownerId, recordedBy: userId, idempotencyKey: key },
        select: "_id amountMinor paymentMethod recordedAt createdAt",
        referenceField: null,
      };
    case "delivery_collection":
      return {
        model: DeliveryCollectionModel,
        filter: { ownerId, reconciledBy: userId, idempotencyKey: key },
        select: "_id salesInvoiceId collectedAmountMinor paymentMethod reconciledAt createdAt",
        referenceField: null,
      };
    case "customer_adjustment":
      return {
        model: CustomerLedgerModel,
        filter: { ownerId, performedBy: userId, idempotencyKey: key },
        select: "_id deltaMinor entryType createdAt",
        referenceField: null,
      };
    case "daily_closing":
      return {
        model: DailyClosingModel,
        filter: { ownerId, closedBy: userId, idempotencyKey: key },
        select: "_id closingNumber businessDate status createdAt",
        referenceField: "closingNumber",
      };
    case "shift_handover":
      return {
        model: ShiftHandoverModel,
        filter: { ownerId, employeeId: userId, idempotencyKey: key },
        select: "_id handoverStatus expectedCashMinor actualCashMinor createdAt",
        referenceField: null,
      };
    case "stock_transfer":
      return {
        model: StockTransferModel,
        filter: { ownerId, idempotencyKey: key },
        select: "_id transferNumber status createdAt",
        referenceField: "transferNumber",
      };
    default:
      return null;
  }
}

/**
 * Read-only verification of whether a transaction with `idempotencyKey` was already
 * committed on the server before a network drop interrupted the response.
 * NEVER mutates state or creates records.
 */
export const getTransactionStatus = async ({ type, idempotencyKey }, user) => {
  const desc = buildTransactionStatusDescriptor({ type, idempotencyKey, user });
  if (!desc) {
    return {
      exists: false,
      type,
      idempotencyKey,
      entityId: null,
      referenceNumber: null,
      status: null,
      createdAt: null,
    };
  }

  const doc = await desc.model
    .findOne(desc.filter)
    .select(desc.select)
    .lean();

  if (!doc) {
    return {
      exists: false,
      type,
      idempotencyKey,
      entityId: null,
      referenceNumber: null,
      status: null,
      createdAt: null,
    };
  }

  const referenceNumber = desc.referenceField
    ? (doc[desc.referenceField] ?? null)
    : null;

  const base = {
    exists: true,
    type,
    idempotencyKey,
    entityId: String(doc._id),
    referenceNumber: referenceNumber ? String(referenceNumber) : null,
    status: doc.status ?? doc.handoverStatus ?? "completed",
    createdAt: doc.createdAt ?? doc.soldAt ?? doc.returnedAt ?? doc.recordedAt ?? null,
  };

  if (type === "sale") {
    base.sale = await getSale(doc._id, user);
  }

  return base;
};
