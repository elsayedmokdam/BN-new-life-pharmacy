#!/usr/bin/env node
/**
 * STRICTLY READ-ONLY AUDIT SCRIPT
 * Inspects existing Delivery Sales Invoices (`invoiceType: "delivery"`) for inconsistent
 * payment / collection states (for example, delivery invoices marked paid/completed at POS
 * creation without any DeliveryCollection record, or missing `collectionStatus`).
 *
 * NEVER modifies, reverses, or deletes any database record.
 * Usage: node scripts/audit-inconsistent-delivery-invoices.mjs
 */
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
const __dir = dirname(fileURLToPath(import.meta.url));
const nodeEnv = process.env.NODE_ENV ?? "development";
dotenv.config({ path: resolve(__dir, `../.env.${nodeEnv}`) });
dotenv.config({ path: resolve(__dir, "../.env") });
import mongoose from "mongoose";
import {
  DeliveryCollectionModel,
  SalePaymentModel,
  SalesInvoiceModel,
} from "../src/DB/models/index.js";

const DB_URI =
  process.env.DB_URI ??
  "mongodb://127.0.0.1:27017/newlife_pharmacy?replicaSet=rs0";

const runAudit = async () => {
  if (!DB_URI) {
    console.error("ERROR: DB_URI is not configured in environment.");
    process.exit(1);
  }

  await mongoose.connect(DB_URI, { serverSelectionTimeoutMS: 5000 });
  try {
    const deliveryInvoices = await SalesInvoiceModel.find({
      invoiceType: "delivery",
    })
      .select(
        "_id ownerId branchId invoiceNumber soldAt status deliveryStatus collectionStatus paymentStatus paymentMethod subtotalMinor discountMinor deliveryFeeMinor totalMinor paidMinor unpaidMinor creditAppliedMinor returnedValueMinor settledUnpaidDebtMinor",
      )
      .sort({ soldAt: -1 })
      .lean();

    const invoiceIds = deliveryInvoices.map((d) => d._id);
    const [collections, salePayments] = invoiceIds.length
      ? await Promise.all([
          DeliveryCollectionModel.find({
            salesInvoiceId: { $in: invoiceIds },
          })
            .select("_id salesInvoiceId entryType collectedAmountMinor paymentMethod reconciledAt")
            .lean(),
          SalePaymentModel.find({
            salesInvoiceId: { $in: invoiceIds },
          })
            .select("_id salesInvoiceId kind direction paymentMethod amountMinor recordedAt")
            .lean(),
        ])
      : [[], []];

    const collectionsBySale = new Map();
    for (const c of collections) {
      const k = String(c.salesInvoiceId);
      if (!collectionsBySale.has(k)) collectionsBySale.set(k, []);
      collectionsBySale.get(k).push(c);
    }

    const paymentsBySale = new Map();
    for (const p of salePayments) {
      const k = String(p.salesInvoiceId);
      if (!paymentsBySale.has(k)) paymentsBySale.set(k, []);
      paymentsBySale.get(k).push(p);
    }

    const findings = [];
    for (const inv of deliveryInvoices) {
      const idStr = String(inv._id);
      const cols = collectionsBySale.get(idStr) ?? [];
      const pays = paymentsBySale.get(idStr) ?? [];
      const anomalies = [];

      const hasUpfrontSalePayment = pays.some((p) => p.kind === "sale");
      const hasDeliveryCollections = cols.some((c) => c.entryType !== "reversal");

      if (
        (inv.paidMinor ?? 0) > 0 &&
        !hasDeliveryCollections &&
        hasUpfrontSalePayment
      ) {
        anomalies.push("PAID_AT_POS_WITHOUT_COURIER_RECONCILIATION");
      }
      if (
        inv.collectionStatus === "fully_collected" &&
        !hasDeliveryCollections &&
        (inv.returnedValueMinor ?? 0) === 0 &&
        (inv.settledUnpaidDebtMinor ?? 0) === 0
      ) {
        anomalies.push("MARKED_FULLY_COLLECTED_WITHOUT_DELIVERY_COLLECTION");
      }
      if (!inv.collectionStatus) {
        anomalies.push("MISSING_COLLECTION_STATUS_LEGACY");
      }
      const expectedTotal =
        (inv.subtotalMinor ?? 0) -
        (inv.discountMinor ?? 0) +
        (inv.deliveryFeeMinor ?? 0);
      if (expectedTotal !== (inv.totalMinor ?? 0)) {
        anomalies.push("TOTAL_MINOR_MISMATCH");
      }

      if (anomalies.length > 0) {
        findings.push({
          invoiceId: idStr,
          invoiceNumber: inv.invoiceNumber,
          ownerId: String(inv.ownerId),
          branchId: String(inv.branchId),
          soldAt: inv.soldAt,
          status: inv.status,
          deliveryStatus: inv.deliveryStatus,
          collectionStatus: inv.collectionStatus ?? null,
          paymentStatus: inv.paymentStatus,
          totalMinor: inv.totalMinor,
          deliveryFeeMinor: inv.deliveryFeeMinor ?? 0,
          paidMinor: inv.paidMinor ?? 0,
          unpaidMinor: inv.unpaidMinor ?? 0,
          deliveryCollectionCount: cols.length,
          upfrontSalePaymentCount: pays.filter((p) => p.kind === "sale").length,
          anomalies,
        });
      }
    }

    console.log(
      JSON.stringify(
        {
          mode: "READ_ONLY_AUDIT",
          auditedAt: new Date().toISOString(),
          totalDeliveryInvoicesScanned: deliveryInvoices.length,
          inconsistentCount: findings.length,
          findings,
        },
        null,
        2,
      ),
    );
  } finally {
    await mongoose.disconnect();
  }
};

runAudit().catch((err) => {
  console.error("AUDIT_ERROR:", err?.message || err);
  process.exit(1);
});
