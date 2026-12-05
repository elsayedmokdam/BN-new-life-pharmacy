import { describe, it } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import request from "supertest";
import { createApp } from "../src/app.js";
import {
  DeliveryCollectionStatusEnum,
  DeliveryStatusEnum,
  PaymentMethodEnum,
  SaleInvoiceTypeEnum,
  SalePaymentKindEnum,
  SaleStatusEnum,
} from "../src/common/enum/index.js";
import {
  assertValidDeliveryTransition,
  buildPendingDeliverySummaryMatch,
  computeDeliveryReconciliation,
  computeRemainingCollectibleMinor,
  deriveCollectionStatus,
} from "../src/modules/delivery/delivery.service.js";
import {
  computeDeliveryReturnSettlement,
  resolveDeliveryInitialSettlement,
} from "../src/modules/sale/sale.service.js";
import { createSaleSchema } from "../src/schema/sale/sale.schema.js";
import { computeDailyClosingSummary } from "../src/modules/dailyClosing/dailyClosing.calc.js";
import { buildTransactionStatusDescriptor } from "../src/modules/transaction/transaction.service.js";

describe("Delivery Sales — Pending Collection & Courier Reconciliation Workflow", () => {
  it("decouples physical delivery status from financial collection status", () => {
    assert.equal(
      assertValidDeliveryTransition(
        DeliveryStatusEnum.PREPARING,
        DeliveryStatusEnum.OUT_FOR_DELIVERY,
      ),
      true,
    );
    assert.equal(
      assertValidDeliveryTransition(
        DeliveryStatusEnum.OUT_FOR_DELIVERY,
        DeliveryStatusEnum.DELIVERED,
      ),
      true,
    );
    assert.equal(
      assertValidDeliveryTransition(
        DeliveryStatusEnum.DELIVERED,
        DeliveryStatusEnum.PARTIALLY_RETURNED,
      ),
      true,
    );
    assert.throws(
      () =>
        assertValidDeliveryTransition(
          DeliveryStatusEnum.RETURNED,
          DeliveryStatusEnum.OUT_FOR_DELIVERY,
        ),
      /Cannot transition delivery status/,
    );

    // A delivered order with 0 paid MUST remain pending_collection!
    const deliveredUnpaid = {
      invoiceType: SaleInvoiceTypeEnum.DELIVERY,
      deliveryStatus: DeliveryStatusEnum.DELIVERED,
      collectionStatus: DeliveryCollectionStatusEnum.PENDING_COLLECTION,
      totalMinor: 50000,
      paidMinor: 0,
      unpaidMinor: 50000,
      status: SaleStatusEnum.PENDING_DELIVERY,
    };
    assert.equal(
      deriveCollectionStatus(deliveredUnpaid),
      DeliveryCollectionStatusEnum.PENDING_COLLECTION,
    );
    assert.equal(computeRemainingCollectibleMinor(deliveredUnpaid), 50000);
  });

  it("supports partial collections across multiple attempts without silently marking fully collected", () => {
    // Attempt 1: 200 EGP partial cash collection out of 500 EGP
    const attempt1 = computeDeliveryReconciliation({
      expectedAmountMinor: 50000,
      collectedAmountMinor: 20000,
      priorPaidMinor: 0,
      shortfallResolution: "keep_pending",
      discrepancyReason: "Customer paid 200 EGP cash; courier collecting balance tomorrow",
      currentDeliveryStatus: DeliveryStatusEnum.DELIVERED,
    });
    assert.equal(attempt1.shortfallMinor, 30000);
    assert.equal(attempt1.remainingUnpaidMinor, 30000);
    assert.equal(
      attempt1.resultingCollectionStatus,
      DeliveryCollectionStatusEnum.PARTIALLY_COLLECTED,
    );
    assert.equal(attempt1.resultingSaleStatus, SaleStatusEnum.PENDING_DELIVERY);
    assert.equal(attempt1.resultingDeliveryStatus, DeliveryStatusEnum.DELIVERED);
    assert.equal(attempt1.isFullySettled, false);

    // Attempt 2: Remaining 300 EGP paid via Visa -> fully_collected & completed
    const attempt2 = computeDeliveryReconciliation({
      expectedAmountMinor: 30000,
      collectedAmountMinor: 30000,
      priorPaidMinor: 20000,
      currentDeliveryStatus: DeliveryStatusEnum.DELIVERED,
    });
    assert.equal(attempt2.shortfallMinor, 0);
    assert.equal(attempt2.remainingUnpaidMinor, 0);
    assert.equal(
      attempt2.resultingCollectionStatus,
      DeliveryCollectionStatusEnum.FULLY_COLLECTED,
    );
    assert.equal(attempt2.resultingSaleStatus, SaleStatusEnum.COMPLETED);
    assert.equal(attempt2.isFullySettled, true);
  });

  it("requires Owner authorization and explanation for over-collection exceptions", () => {
    // Staff without owner authorization -> 403 Forbidden
    assert.throws(
      () =>
        computeDeliveryReconciliation({
          expectedAmountMinor: 25000,
          collectedAmountMinor: 27000,
          discrepancyReason: "Customer gave extra 20 EGP",
          ownerAuthorized: false,
        }),
      (err) => err.cause?.status === 403 && /Owner authorization/.test(err.message),
    );

    // Owner with missing reason -> 400 BadRequest
    assert.throws(
      () =>
        computeDeliveryReconciliation({
          expectedAmountMinor: 25000,
          collectedAmountMinor: 27000,
          discrepancyReason: "",
          ownerAuthorized: true,
        }),
      (err) => err.cause?.status === 400,
    );

    // Owner with valid reason -> succeeds
    const approved = computeDeliveryReconciliation({
      expectedAmountMinor: 25000,
      collectedAmountMinor: 27000,
      discrepancyReason: "Owner approved 20 EGP rounding surplus",
      ownerAuthorized: true,
      currentDeliveryStatus: DeliveryStatusEnum.DELIVERED,
    });
    assert.equal(approved.excessMinor, 2000);
    assert.equal(
      approved.resultingCollectionStatus,
      DeliveryCollectionStatusEnum.FULLY_COLLECTED,
    );
  });

  it("flags rider shortage as reconciliation_required and blocks zero-amount keep_pending", () => {
    assert.throws(
      () =>
        computeDeliveryReconciliation({
          expectedAmountMinor: 25000,
          collectedAmountMinor: 0,
          shortfallResolution: "keep_pending",
          discrepancyReason: "Nothing collected",
        }),
      /greater than zero/,
    );

    const riderShort = computeDeliveryReconciliation({
      expectedAmountMinor: 25000,
      collectedAmountMinor: 20000,
      shortfallResolution: "rider_shortage",
      discrepancyReason: "Courier short by 50 EGP on return",
      currentDeliveryStatus: DeliveryStatusEnum.DELIVERED,
    });
    assert.equal(riderShort.riderShortageMinor, 5000);
    assert.equal(
      riderShort.resultingCollectionStatus,
      DeliveryCollectionStatusEnum.RECONCILIATION_REQUIRED,
    );
    assert.equal(riderShort.isFullySettled, false);
  });

  it("caps delivery return monetary refunds strictly at collected amount (zero bogus drawer refund for unpaid deliveries)", () => {
    // 1. Unpaid 500 EGP failed delivery returned in full -> 0 cash refunded, unpaid drops 500 -> 0
    const unpaidFull = computeDeliveryReturnSettlement({
      isDelivery: true,
      totalReturnValueMinor: 50000,
      currentUnpaidMinor: 50000,
      paidMinor: 0,
    });
    assert.equal(unpaidFull.unpaidOffsetMinor, 50000);
    assert.equal(unpaidFull.actualRefundMinor, 0);
    assert.equal(unpaidFull.monetaryRefundDue, 0);
    assert.equal(unpaidFull.nextUnpaidMinor, 0);

    // 2. Partially paid (200 EGP collected) 500 EGP delivery returned in full -> 300 offsets unpaid, ONLY 200 refunded!
    const partialPaidFullReturn = computeDeliveryReturnSettlement({
      isDelivery: true,
      totalReturnValueMinor: 50000,
      currentUnpaidMinor: 30000,
      paidMinor: 20000,
    });
    assert.equal(partialPaidFullReturn.unpaidOffsetMinor, 30000);
    assert.equal(partialPaidFullReturn.actualRefundMinor, 20000);
    assert.equal(partialPaidFullReturn.monetaryRefundDue, 20000);
    assert.equal(partialPaidFullReturn.nextUnpaidMinor, 0);

    // 3. Partial return of 150 EGP on 500 EGP unpaid delivery -> unpaid drops 500 -> 350, 0 cash refund
    const unpaidPartialReturn = computeDeliveryReturnSettlement({
      isDelivery: true,
      totalReturnValueMinor: 15000,
      currentUnpaidMinor: 50000,
      paidMinor: 0,
    });
    assert.equal(unpaidPartialReturn.unpaidOffsetMinor, 15000);
    assert.equal(unpaidPartialReturn.monetaryRefundDue, 0);
    assert.equal(unpaidPartialReturn.nextUnpaidMinor, 35000);
  });

  it("integrates delivery_collection & reversal into Daily Closing with strict Cash vs. Non-Cash isolation", () => {
    const summary = computeDailyClosingSummary({
      openingCashMinor: 100000, // 1,000 EGP opening
      payments: [
        // Cash delivery collection: +200 EGP (MUST increase expectedCashMinor!)
        {
          kind: SalePaymentKindEnum.DELIVERY_COLLECTION,
          paymentMethod: PaymentMethodEnum.CASH,
          amountMinor: 20000,
        },
        // Non-cash delivery collections: NEVER touch expectedCashMinor!
        {
          kind: SalePaymentKindEnum.DELIVERY_COLLECTION,
          paymentMethod: PaymentMethodEnum.WALLET,
          amountMinor: 15000,
        },
        {
          kind: SalePaymentKindEnum.DELIVERY_COLLECTION,
          paymentMethod: PaymentMethodEnum.BANK_TRANSFER,
          amountMinor: 10000,
        },
        {
          kind: SalePaymentKindEnum.DELIVERY_COLLECTION,
          paymentMethod: PaymentMethodEnum.VISA,
          amountMinor: 30000,
        },
        // Audited reversal of 50 EGP Cash delivery collection: MUST decrease expectedCashMinor!
        {
          kind: SalePaymentKindEnum.DELIVERY_COLLECTION_REVERSAL,
          paymentMethod: PaymentMethodEnum.CASH,
          amountMinor: 5000,
        },
        // Audited reversal of 100 EGP Visa delivery collection: MUST NOT touch expectedCashMinor!
        {
          kind: SalePaymentKindEnum.DELIVERY_COLLECTION_REVERSAL,
          paymentMethod: PaymentMethodEnum.VISA,
          amountMinor: 10000,
        },
      ],
      actualCashMinor: 115000,
    });

    assert.equal(summary.cashCollectionsMinor, 20000);
    assert.equal(summary.walletCollectionsMinor, 15000);
    assert.equal(summary.bankTransferCollectionsMinor, 10000);
    assert.equal(summary.visaCollectionsMinor, 30000);
    assert.equal(summary.netCashMinor, 15000);
    assert.equal(summary.netWalletMinor, 15000);
    assert.equal(summary.netBankTransferMinor, 10000);
    assert.equal(summary.netVisaMinor, 20000);
    // Expected Cash = 100000 opening + 20000 cash delivery collection - 5000 cash reversal = 115000
    assert.equal(summary.expectedCashMinor, 115000);
    assert.equal(summary.differenceMinor, 0);
    assert.equal(summary.discrepancyStatus, "balanced");
  });

  it("supports delivery_collection in transaction recovery descriptor with strict tenant/actor scoping", () => {
    const desc = buildTransactionStatusDescriptor({
      type: "delivery_collection",
      idempotencyKey: "dcol-test-1234",
      user: { _id: "u1", ownerId: "owner-1" },
    });
    assert.ok(desc);
    assert.deepEqual(desc.filter, {
      ownerId: "owner-1",
      reconciledBy: "u1",
      idempotencyKey: "dcol-test-1234",
    });
  });

  it("HTTP contract: new delivery dispatch, reversal, and fail-return endpoints require authentication", async () => {
    const app = createApp();
    const endpoints = [
      ["get", "/sales/deliveries/pending"],
      ["post", "/sales/507f1f77bcf86cd799439011/delivery-dispatch"],
      [
        "post",
        "/sales/507f1f77bcf86cd799439011/delivery-collections/507f1f77bcf86cd799439012/reverse",
      ],
      ["post", "/sales/507f1f77bcf86cd799439011/delivery-fail-return"],
    ];
    for (const [method, path] of endpoints) {
      const res = await request(app)[method](path);
      assert.equal(
        res.status,
        401,
        `${method.toUpperCase()} ${path} must reject unauthenticated calls with 401`,
      );
    }
  });

  it("strictly rejects upfront payments, cashReceivedMinor, and credit settlement fields on Delivery invoice creation while leaving Immediate sales unchanged", () => {
    const schema = createSaleSchema(0);
    const headers = { "accept-language": "0" };
    const baseDeliveryBody = {
      branchId: "507f1f77bcf86cd799439011",
      invoiceType: SaleInvoiceTypeEnum.DELIVERY,
      deliveryAssigneeId: "507f1f77bcf86cd799439022",
      deliveryFeeMinor: 2500,
      items: [{ medicineId: "507f1f77bcf86cd799439033", quantity: 2 }],
    };

    // Valid Delivery creation without upfront payment succeeds
    const validDelivery = schema.safeParse({ headers, body: baseDeliveryBody });
    assert.equal(validDelivery.success, true);

    // Rejects upfront payments array
    const withPayments = schema.safeParse({
      headers,
      body: {
        ...baseDeliveryBody,
        payments: [{ paymentMethod: "cash", amountMinor: 10000 }],
      },
    });
    assert.equal(withPayments.success, false);

    // Rejects upfront cashReceivedMinor > 0
    const withCash = schema.safeParse({
      headers,
      body: { ...baseDeliveryBody, cashReceivedMinor: 5000 },
    });
    assert.equal(withCash.success, false);

    // Rejects applyCustomerCredit / transferOverpaymentToCredit / allowPartialPayment
    for (const flag of [
      "applyCustomerCredit",
      "transferOverpaymentToCredit",
      "allowPartialPayment",
    ]) {
      const rejected = schema.safeParse({
        headers,
        body: { ...baseDeliveryBody, [flag]: true },
      });
      assert.equal(rejected.success, false, `Delivery must reject ${flag}: true`);
    }

    // Service-level guard also rejects upfront payments and computes product + delivery fee cleanly
    assert.throws(
      () =>
        resolveDeliveryInitialSettlement({
          subtotalMinor: 50000,
          deliveryFeeMinor: 2500,
          payments: [{ paymentMethod: "cash", amountMinor: 52500 }],
        }),
      (err) => err.cause?.status === 400,
    );

    const settled = resolveDeliveryInitialSettlement({
      subtotalMinor: 50000,
      totalDiscountMinor: 5000,
      deliveryFeeMinor: 2500,
    });
    assert.equal(settled.productNetMinor, 45000);
    assert.equal(settled.deliveryFeeMinor, 2500);
    assert.equal(settled.totalMinor, 47500);
    assert.equal(settled.paidMinor, 0);
    assert.equal(settled.unpaidMinor, 47500);
    assert.equal(settled.recordedPayments.length, 0);
    assert.equal(settled.netCashInDrawerMinor, 0);
    assert.equal(settled.status, SaleStatusEnum.PENDING_DELIVERY);
    assert.equal(
      settled.collectionStatus,
      DeliveryCollectionStatusEnum.PENDING_COLLECTION,
    );

    // Immediate sale still accepts payments, cashReceivedMinor, and customer credit unchanged
    const validImmediate = schema.safeParse({
      headers,
      body: {
        branchId: "507f1f77bcf86cd799439011",
        invoiceType: SaleInvoiceTypeEnum.IMMEDIATE,
        payments: [{ paymentMethod: "cash", amountMinor: 50000 }],
        applyCustomerCredit: true,
        items: [{ medicineId: "507f1f77bcf86cd799439033", quantity: 2 }],
      },
    });
    assert.equal(validImmediate.success, true);
  });

  it("casts ownerId and branchScope to ObjectId inside buildPendingDeliverySummaryMatch for MongoDB aggregate", () => {
    const ownerStr = "507f1f77bcf86cd799439001";
    const branchA = "507f1f77bcf86cd799439011";
    const branchB = "507f1f77bcf86cd799439012";

    // Single branch string (Owner selected branch or Staff single branch)
    const singleMatch = buildPendingDeliverySummaryMatch({
      ownerId: ownerStr,
      branchScope: branchA,
    });
    assert.ok(singleMatch.ownerId instanceof mongoose.Types.ObjectId);
    assert.ok(singleMatch.branchId instanceof mongoose.Types.ObjectId);
    assert.equal(String(singleMatch.branchId), branchA);

    // Staff multi-branch `{ $in: string[] }`
    const multiMatch = buildPendingDeliverySummaryMatch({
      ownerId: ownerStr,
      branchScope: { $in: [branchA, branchB] },
    });
    assert.ok(Array.isArray(multiMatch.branchId.$in));
    assert.ok(multiMatch.branchId.$in[0] instanceof mongoose.Types.ObjectId);
    assert.ok(multiMatch.branchId.$in[1] instanceof mongoose.Types.ObjectId);

    // Owner all branches (`undefined`)
    const allMatch = buildPendingDeliverySummaryMatch({
      ownerId: ownerStr,
      branchScope: undefined,
    });
    assert.ok(allMatch.ownerId instanceof mongoose.Types.ObjectId);
    assert.equal("branchId" in allMatch, false);
  });
});
