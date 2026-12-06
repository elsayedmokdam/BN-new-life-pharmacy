import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  resolveSubscriptionReminderInterval,
  SUBSCRIPTION_REMINDER_INTERVALS,
} from "../src/common/services/scheduler.service.js";
import { buildOnboardingChecklist } from "../src/modules/onboarding/onboarding.service.js";

describe("Phase C — Subscription Expiry Reminders (10, 5, 1, 0) & Onboarding", () => {
  it("supports all 4 expiry reminder intervals (10, 5, 1, 0) with deduplication", () => {
    assert.deepEqual(SUBSCRIPTION_REMINDER_INTERVALS, [10, 5, 1, 0]);
    const exp = new Date("2026-12-20T00:00:00Z");

    assert.equal(resolveSubscriptionReminderInterval(11, [], exp), null);
    assert.equal(resolveSubscriptionReminderInterval(10, [], exp), 10);
    assert.equal(resolveSubscriptionReminderInterval(5, [], exp), 5);
    assert.equal(resolveSubscriptionReminderInterval(1, [], exp), 1);
    assert.equal(resolveSubscriptionReminderInterval(0, [], exp), 0);
    assert.equal(resolveSubscriptionReminderInterval(-1, [], exp), 0);

    // Once sent for that expiresAt, must not duplicate
    const sent = [{ intervalDays: 0, forExpiresAt: exp, sentAt: new Date() }];
    assert.equal(resolveSubscriptionReminderInterval(0, sent, exp), null);
    assert.equal(resolveSubscriptionReminderInterval(-1, sent, exp), null);

    // After renewal to a new expiresAt, interval 0 becomes eligible again
    const renewedExp = new Date("2027-01-20T00:00:00Z");
    assert.equal(resolveSubscriptionReminderInterval(0, sent, renewedExp), 0);
  });

  it("computes progressive onboarding checklist from real tenant counts without fake records", () => {
    const fresh = buildOnboardingChecklist(
      {
        hasProfileDetails: false,
        branchCount: 1,
        staffCount: 0,
        supplierCount: 0,
        medicineCount: 0,
        stockCount: 0,
        purchaseCount: 0,
        saleCount: 0,
      },
      {},
    );
    assert.equal(fresh.actualCompletedCount, 1);
    assert.equal(fresh.completedCount, 1);
    assert.equal(fresh.totalCount, 8);
    assert.equal(fresh.isCompleted, false);

    // Skipped steps count toward checklist progress without altering actual completion
    const withSkips = buildOnboardingChecklist(
      {
        hasProfileDetails: true,
        branchCount: 1,
        staffCount: 0,
        supplierCount: 1,
        medicineCount: 1,
        stockCount: 1,
        purchaseCount: 1,
        saleCount: 1,
      },
      { skippedSteps: ["staff_permissions"] },
    );
    assert.equal(withSkips.actualCompletedCount, 7);
    assert.equal(withSkips.completedCount, 8);
    assert.equal(withSkips.percentComplete, 100);
    assert.equal(withSkips.isCompleted, true);
  });
});
