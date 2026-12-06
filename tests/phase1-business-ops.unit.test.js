import test from "node:test";
import assert from "node:assert/strict";
import {
  computeRemainingSubscriptionDays,
  resolveSubscriptionReminderInterval,
} from "../src/common/services/scheduler.service.js";
import { evaluateNearExpiry } from "../src/modules/accounting/fefo.service.js";
import {
  isOtherExpenseCategory,
  resolveExpenseGroup,
} from "../src/modules/expense/expense.service.js";
import { ExpenseGroupEnum } from "../src/common/enum/index.js";

test("Subscription reminders: computes remaining days in tenant timezone and fires 10, 5, 1 intervals exactly once", () => {
  const now = new Date("2026-12-01T10:00:00Z"); // 12:00 Cairo
  const exp10 = new Date("2026-12-11T10:00:00Z");
  const exp5 = new Date("2026-12-06T10:00:00Z");
  const exp1 = new Date("2026-12-02T10:00:00Z");
  const exp15 = new Date("2026-12-16T10:00:00Z");
  const expired = new Date("2026-11-30T10:00:00Z");

  assert.equal(computeRemainingSubscriptionDays(exp10, "Africa/Cairo", now), 10);
  assert.equal(computeRemainingSubscriptionDays(exp5, "Africa/Cairo", now), 5);
  assert.equal(computeRemainingSubscriptionDays(exp1, "Africa/Cairo", now), 1);

  assert.equal(resolveSubscriptionReminderInterval(10, [], exp10), 10);
  assert.equal(resolveSubscriptionReminderInterval(5, [], exp5), 5);
  assert.equal(resolveSubscriptionReminderInterval(1, [], exp1), 1);
  assert.equal(resolveSubscriptionReminderInterval(15, [], exp15), null);
  assert.equal(resolveSubscriptionReminderInterval(0, [], expired), 0);
  assert.equal(
    resolveSubscriptionReminderInterval(
      0,
      [{ intervalDays: 0, forExpiresAt: expired, sentAt: now }],
      expired,
    ),
    null,
  );

  // Deduplication: once 10-day interval is recorded for this expiresAt, never resend
  const sent = [{ intervalDays: 10, forExpiresAt: exp10, sentAt: now }];
  assert.equal(resolveSubscriptionReminderInterval(10, sent, exp10), null);
  assert.equal(resolveSubscriptionReminderInterval(8, sent, exp10), null);

  // When day 5 arrives, 5-day interval fires cleanly
  assert.equal(resolveSubscriptionReminderInterval(5, sent, exp10), 5);

  // If renewed (new expiresAt), 10-day reminder fires again for the new cycle
  const renewedExp = new Date("2027-01-11T10:00:00Z");
  assert.equal(resolveSubscriptionReminderInterval(10, sent, renewedExp), 10);
});

test("Near-expiry FEFO evaluator flags earliest eligible batch within threshold and excludes zero-qty batches", () => {
  const in20Days = new Date(Date.now() + 20 * 86_400_000);
  const in180Days = new Date(Date.now() + 180 * 86_400_000);

  const res = evaluateNearExpiry(
    [
      { _id: "b0", batchNumber: "B-ZERO", expiryDate: in20Days, remainingQuantity: 0 },
      { _id: "b1", batchNumber: "B-SOON", expiryDate: in20Days, remainingQuantity: 12 },
      { _id: "b2", batchNumber: "B-LATER", expiryDate: in180Days, remainingQuantity: 40 },
    ],
    90,
    "Africa/Cairo",
  );

  assert.equal(res.isNearExpiry, true);
  assert.equal(res.nearestEligibleBatch.batchNumber, "B-SOON");
  assert.equal(res.nearestEligibleBatch.remainingQuantity, 12);
  assert.equal(res.eligibleBatches.length, 2);
  assert.equal(res.eligibleBatches[1].isNearExpiry, false);

  // Respects tighter owner-configured threshold (e.g., 10 days)
  const tighter = evaluateNearExpiry(
    [{ _id: "b1", batchNumber: "B-SOON", expiryDate: in20Days, remainingQuantity: 12 }],
    10,
    "Africa/Cairo",
  );
  assert.equal(tighter.isNearExpiry, false);
});

test("Expense category helpers detect 'Other' (code/EN/AR) and classify expense groups cleanly", () => {
  assert.equal(isOtherExpenseCategory({ code: "other", name: "Misc" }), true);
  assert.equal(isOtherExpenseCategory({ name: "Other", nameAr: "أخرى" }), true);
  assert.equal(isOtherExpenseCategory({ name: "Custom", nameAr: "أخرى" }), true);
  assert.equal(isOtherExpenseCategory({ name: "Rent", nameAr: "الإيجار" }), false);

  assert.equal(resolveExpenseGroup({ name: "Other" }), ExpenseGroupEnum.OTHER);
  assert.equal(
    resolveExpenseGroup({ code: "salaries", name: "Salaries" }),
    ExpenseGroupEnum.EMPLOYEE_COMPENSATION,
  );
  assert.equal(
    resolveExpenseGroup({ name: "Electricity" }),
    ExpenseGroupEnum.OPERATING,
  );
});
