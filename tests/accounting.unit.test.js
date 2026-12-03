import test from "node:test";
import assert from "node:assert/strict";
import {
  computeHandoverReconciliation,
  computePurchaseLine,
  computeReturnLineRefund,
  computeWeightedAverageCost,
} from "../src/modules/accounting/costing.calc.js";
import { divRoundHalfUp, formatMinor, percentOf } from "../src/modules/accounting/money.js";
import { createReturnSchema, createSaleSchema } from "../src/schema/sale/sale.schema.js";
import { createExpenseSchema } from "../src/schema/expense/expense.schema.js";
import { createSubscriptionSchema } from "../src/schema/subscription/subscription.schema.js";

const ID = "64b64c4f5f1b2c0012345678";

test("integer minor-unit arithmetic is exact and decimal-safe", () => {
  assert.equal(percentOf(100000, 1000), 10000); // 10% of 1000.00 = 100.00
  assert.equal(divRoundHalfUp(90000, 12), 7500);
  assert.equal(divRoundHalfUp(1, 2), 1);
  assert.equal(formatMinor(123450), "1234.50");
  assert.equal(formatMinor(-505), "-5.05");
});

test("purchase line costing handles discounts and bonus quantities accurately", () => {
  // 10 paid @ 100.00, 10% discount, 2 bonus -> net 900.00 / 12 units = 75.00/unit
  const line = computePurchaseLine({
    quantity: 10,
    bonusQuantity: 2,
    unitPurchasePriceMinor: 10000,
    discountType: "percent",
    discountValue: 1000,
  });
  assert.equal(line.lineGrossTotalMinor, 100000);
  assert.equal(line.lineDiscountMinor, 10000);
  assert.equal(line.lineNetTotalMinor, 90000);
  assert.equal(line.totalReceivedQty, 12);
  assert.equal(line.effectiveUnitCostMinor, 7500);
});

test("weighted average cost updates accurately across multiple purchases", () => {
  // Existing 12 @ 75.00 (900.00) + incoming 8 @ 100.00 (800.00) => 1700.00 / 20 = 85.00
  const wac = computeWeightedAverageCost({
    existingQty: 12,
    existingAvgCostMinor: 7500,
    incomingQty: 8,
    incomingTotalCostMinor: 80000,
  });
  assert.equal(wac, 8500);
});

test("return line refund proportions respect original discounts", () => {
  assert.equal(
    computeReturnLineRefund({
      origLineTotalMinor: 9000,
      origQuantity: 3,
      returnQuantity: 1,
    }),
    3000,
  );
});

test("blind cash handover computes expected cash, surplus, shortage and balanced correctly", () => {
  const shortage = computeHandoverReconciliation({
    openingCashMinor: 100000,
    cashSalesTotalMinor: 845000,
    cashRefundsTotalMinor: 15000,
    cashExpensesTotalMinor: 10000,
    cashWithdrawalsTotalMinor: 300000,
    actualCashMinor: 618000,
  });
  assert.equal(shortage.expectedCashMinor, 620000);
  assert.equal(shortage.differenceMinor, -2000);
  assert.equal(shortage.discrepancyStatus, "shortage");

  const surplus = computeHandoverReconciliation({
    openingCashMinor: 50000,
    cashSalesTotalMinor: 100000,
    actualCashMinor: 152500,
  });
  assert.equal(surplus.differenceMinor, 2500);
  assert.equal(surplus.discrepancyStatus, "surplus");

  const balanced = computeHandoverReconciliation({
    openingCashMinor: 50000,
    cashSalesTotalMinor: 100000,
    actualCashMinor: 150000,
  });
  assert.equal(balanced.differenceMinor, 0);
  assert.equal(balanced.discrepancyStatus, "balanced");
});

test("PAYMENT POLICY: subscriptions stay cash-only; sales & returns allow manual cash/wallet/bank_transfer/visa and reject gateways", () => {
  // Platform subscriptions MUST remain strictly cash-only
  for (const method of ["card", "credit_card", "wallet", "bank_transfer", "visa", "mixed", "online"]) {
    const subRes = createSubscriptionSchema(0).safeParse({
      body: {
        ownerId: ID,
        planId: ID,
        amountMinor: 150000,
        paymentMethod: method,
      },
      headers: {},
    });
    assert.equal(subRes.success, false, `Subscription must reject ${method}`);

    const expRes = createExpenseSchema(0).safeParse({
      body: {
        branchId: ID,
        categoryId: ID,
        amountMinor: 5000,
        expenseDate: "2026-11-29",
        paymentMethod: method,
        description: "Utility bill",
      },
      headers: {},
    });
    assert.equal(expRes.success, false, `Expense must reject ${method}`);
  }

  // Sales & Returns accept manually recorded cash | wallet | bank_transfer | visa
  for (const method of ["cash", "wallet", "bank_transfer", "visa"]) {
    const saleRes = createSaleSchema(0).safeParse({
      body: {
        branchId: ID,
        items: [{ medicineId: ID, quantity: 1 }],
        payments: [{ paymentMethod: method, amountMinor: 5000 }],
      },
      headers: {},
    });
    assert.equal(saleRes.success, true, `Sale must accept manual ${method}`);

    const retRes = createReturnSchema(0).safeParse({
      body: {
        salesInvoiceId: ID,
        items: [{ salesInvoiceItemId: ID, quantity: 1, condition: "sellable" }],
        paymentMethod: method,
        reason: "Customer changed mind",
      },
      headers: {},
    });
    assert.equal(retRes.success, true, `Return must accept manual ${method}`);
  }

  // Sales & Returns MUST still reject unsupported / external gateway methods
  for (const badMethod of ["paypal", "stripe", "apple_pay", "online", "crypto", "card"]) {
    const saleRes = createSaleSchema(0).safeParse({
      body: {
        branchId: ID,
        items: [{ medicineId: ID, quantity: 1 }],
        payments: [{ paymentMethod: badMethod, amountMinor: 5000 }],
      },
      headers: {},
    });
    assert.equal(saleRes.success, false, `Sale must reject ${badMethod}`);

    const retRes = createReturnSchema(0).safeParse({
      body: {
        salesInvoiceId: ID,
        items: [{ salesInvoiceItemId: ID, quantity: 1, condition: "sellable" }],
        paymentMethod: badMethod,
        reason: "Customer changed mind",
      },
      headers: {},
    });
    assert.equal(retRes.success, false, `Return must reject ${badMethod}`);
  }

  // Also reject unknown extra fields via strictObject
  const extraField = createSaleSchema(0).safeParse({
    body: {
      branchId: ID,
      items: [{ medicineId: ID, quantity: 1 }],
      paymentMethod: "cash",
      cashReceivedMinor: 5000,
      stripeToken: "tok_forbidden",
    },
    headers: {},
  });
  assert.equal(extraField.success, false);
});
