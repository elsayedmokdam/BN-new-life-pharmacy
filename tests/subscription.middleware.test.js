import test from "node:test";
import assert from "node:assert/strict";
import { RoleEnum, SubscriptionStatusEnum } from "../src/common/enum/index.js";
import { SubscriptionModel } from "../src/DB/models/index.js";
import { subscriptionGuardMiddleware } from "../src/middleware/subscription.middleware.js";

const withLatestSubscription = async (subscription, run) => {
  const originalFindOne = SubscriptionModel.findOne;
  SubscriptionModel.findOne = () => ({
    sort() {
      return this;
    },
    lean: async () => subscription,
  });
  try {
    await run();
  } finally {
    SubscriptionModel.findOne = originalFindOne;
  }
};

test("subscription guard allows owner actions and features when no subscription exists", async () => {
  await withLatestSubscription(null, async () => {
    const req = {
      user: { role: RoleEnum.OWNER, ownerId: "owner-id" },
    };
    let passed = false;

    await subscriptionGuardMiddleware({ feature: "ocr", write: true })(
      req,
      {},
      () => {
        passed = true;
      },
    );

    assert.equal(passed, true);
    assert.equal(req.subscription, null);
  });
});

test("subscription guard still requires a subscription for staff writes", async () => {
  await withLatestSubscription(null, async () => {
    await assert.rejects(
      subscriptionGuardMiddleware({ write: true })(
        {
          user: { role: RoleEnum.STAFF, ownerId: "owner-id" },
        },
        {},
        () => {},
      ),
      (error) => error.cause?.status === 403,
    );
  });
});

test("subscription guard still blocks writes for expired subscriptions", async () => {
  await withLatestSubscription(
    {
      status: SubscriptionStatusEnum.ACTIVE,
      expiresAt: new Date(0),
      graceEndsAt: new Date(0),
    },
    async () => {
      await assert.rejects(
        subscriptionGuardMiddleware({ write: true })(
          {
            user: { role: RoleEnum.OWNER, ownerId: "owner-id" },
          },
          {},
          () => {},
        ),
        (error) => error.cause?.status === 403,
      );
    },
  );
});
