import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DeliveryStatusEnum } from "../src/common/enum/index.js";
import {
  decryptSensitive,
  encryptSensitive,
  maskNationalId,
} from "../src/common/security/encryption.security.js";
import {
  assertValidDeliveryTransition,
  computeDeliveryReconciliation,
} from "../src/modules/delivery/delivery.service.js";
import { computeHandoverReconciliation } from "../src/modules/accounting/costing.calc.js";

describe("Phase 2 — Delivery Personnel & Delivery Sales Lifecycle", () => {
  it("encrypts and masks national ID without exposing plaintext", () => {
    const raw = "29901011234567";
    const encrypted = encryptSensitive(raw);
    assert.ok(encrypted && encrypted !== raw);
    assert.equal(decryptSensitive(encrypted), raw);
    assert.equal(maskNationalId(raw), "**********4567");
  });

  it("enforces delivery lifecycle state transitions", () => {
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
        DeliveryStatusEnum.DELIVERED_AWAITING_COLLECTION,
      ),
      true,
    );
    assert.throws(
      () =>
        assertValidDeliveryTransition(
          DeliveryStatusEnum.COMPLETED,
          DeliveryStatusEnum.OUT_FOR_DELIVERY,
        ),
      /Cannot transition delivery status/,
    );
    assert.throws(
      () =>
        assertValidDeliveryTransition(
          DeliveryStatusEnum.CANCELLED,
          DeliveryStatusEnum.PREPARING,
        ),
      /Cannot transition delivery status/,
    );
  });

  it("reconciles exact delivery collection cleanly", () => {
    const res = computeDeliveryReconciliation({
      expectedAmountMinor: 25000,
      collectedAmountMinor: 25000,
    });
    assert.equal(res.shortfallMinor, 0);
    assert.equal(res.excessMinor, 0);
    assert.equal(res.isDiscrepancy, false);
    assert.equal(res.resultingPaymentStatus, "paid");
    assert.equal(res.resultingDeliveryStatus, DeliveryStatusEnum.COMPLETED);
  });

  it("requires discrepancy reason and attribution on shortfall (customer_unpaid vs rider_shortage)", () => {
    assert.throws(
      () =>
        computeDeliveryReconciliation({
          expectedAmountMinor: 25000,
          collectedAmountMinor: 20000,
          shortfallAttribution: "rider_shortage",
          discrepancyReason: "  ",
        }),
      /Discrepancy explanation/,
    );

    assert.throws(
      () =>
        computeDeliveryReconciliation({
          expectedAmountMinor: 25000,
          collectedAmountMinor: 20000,
          shortfallAttribution: "customer_unpaid",
          discrepancyReason: "Customer paid partial",
          hasCustomer: false,
        }),
      /customer must be linked/,
    );

    const custDebt = computeDeliveryReconciliation({
      expectedAmountMinor: 25000,
      collectedAmountMinor: 20000,
      shortfallAttribution: "customer_unpaid",
      discrepancyReason: "Customer will pay remaining 50 EGP next visit",
      hasCustomer: true,
    });
    assert.equal(custDebt.shortfallMinor, 5000);
    assert.equal(custDebt.customerDebtDeltaMinor, 5000);
    assert.equal(custDebt.riderShortageMinor, 0);
    assert.equal(custDebt.resultingPaymentStatus, "partial");

    const riderShort = computeDeliveryReconciliation({
      expectedAmountMinor: 25000,
      collectedAmountMinor: 20000,
      shortfallAttribution: "rider_shortage",
      discrepancyReason: "Rider misplaced 50 EGP change",
      hasCustomer: false,
    });
    assert.equal(riderShort.shortfallMinor, 5000);
    assert.equal(riderShort.customerDebtDeltaMinor, 0);
    assert.equal(riderShort.riderShortageMinor, 5000);
    assert.equal(riderShort.resultingPaymentStatus, "paid");
  });

  it("requires discrepancy reason on excess collection", () => {
    assert.throws(
      () =>
        computeDeliveryReconciliation({
          expectedAmountMinor: 25000,
          collectedAmountMinor: 26000,
          discrepancyReason: "",
        }),
      /Discrepancy explanation/,
    );
    const ok = computeDeliveryReconciliation({
      expectedAmountMinor: 25000,
      collectedAmountMinor: 26000,
      discrepancyReason: "Customer left extra 10 EGP tip in drawer",
    });
    assert.equal(ok.excessMinor, 1000);
    assert.equal(ok.isDiscrepancy, true);
  });

  it("includes cashCollectionsTotalMinor in shift handover expectedCashMinor", () => {
    const ho = computeHandoverReconciliation({
      openingCashMinor: 10000,
      cashSalesTotalMinor: 50000,
      cashCollectionsTotalMinor: 15000,
      cashDepositsTotalMinor: 0,
      cashRefundsTotalMinor: 5000,
      cashExpensesTotalMinor: 2000,
      cashWithdrawalsTotalMinor: 0,
      actualCashMinor: 68000,
    });
    assert.equal(ho.expectedCashMinor, 68000);
    assert.equal(ho.differenceMinor, 0);
    assert.equal(ho.discrepancyStatus, "balanced");
  });
});
