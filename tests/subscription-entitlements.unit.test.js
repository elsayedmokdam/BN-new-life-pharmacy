import { describe, it } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import request from "supertest";
import { createApp } from "../src/app.js";
import {
  ActivityActionEnum,
  RoleEnum,
  SubscriptionStatusEnum,
} from "../src/common/enum/index.js";
import {
  DEFAULT_PERMISSION_MAP,
  resolveEffectivePermissions,
} from "../src/common/permissions.catalog.js";
import {
  ActivityLogModel,
  SubscriptionModel,
  SubscriptionPlanModel,
  UserModel,
} from "../src/DB/models/index.js";
import {
  evaluateSubscriptionFeatureAccess,
  subscriptionGuardMiddleware,
} from "../src/middleware/subscription.middleware.js";
import { requirePermission } from "../src/middleware/authorization.middleware.js";
import {
  createPlanSchema,
  syncPlanFeaturesSchema,
  updatePlanSchema,
} from "../src/schema/subscription/subscription.schema.js";
import { syncPlanFeaturesToSubscribers } from "../src/modules/subscription/subscription.service.js";

const futureDate = (days = 30) => new Date(Date.now() + days * 86_400_000);
const pastDate = (days = 5) => new Date(Date.now() - days * 86_400_000);

describe("Phase 2A — Subscription Entitlements, Grace Period & Two-Layer Permissions", () => {
  it("1. defaults new paid opt-in features to false and blocks unsubscribed tenants", () => {
    // Unsubscribed Owner & Staff MUST be blocked from opt-in paid features
    for (const feature of [
      "aiPrescriptionScanner",
      "medicineProfitabilityAnalytics",
    ]) {
      for (const role of [RoleEnum.OWNER, RoleEnum.STAFF]) {
        const dec = evaluateSubscriptionFeatureAccess({
          subscription: null,
          feature,
          write: false,
          role,
        });
        assert.equal(dec.allowed, false);
        assert.equal(dec.code, "FEATURE_NOT_IN_PLAN");
      }
    }

    // Legacy subscription document lacking the new feature keys MUST evaluate to false
    const legacySub = {
      status: SubscriptionStatusEnum.ACTIVE,
      expiresAt: futureDate(30),
      graceEndsAt: futureDate(37),
      planSnapshot: { features: { ocr: true, whatsapp: true } },
    };
    assert.equal(
      evaluateSubscriptionFeatureAccess({
        subscription: legacySub,
        feature: "aiPrescriptionScanner",
        write: true,
        role: RoleEnum.OWNER,
      }).allowed,
      false,
    );
    assert.equal(
      evaluateSubscriptionFeatureAccess({
        subscription: legacySub,
        feature: "medicineProfitabilityAnalytics",
        write: false,
        role: RoleEnum.OWNER,
      }).allowed,
      false,
    );
  });

  it("2. enforces consistent active, grace_period, expired (read vs write), and suspended rules", () => {
    const enabledSnapshot = {
      features: {
        aiPrescriptionScanner: true,
        medicineProfitabilityAnalytics: true,
      },
    };

    // Active: read & write allowed
    const activeSub = {
      status: SubscriptionStatusEnum.ACTIVE,
      expiresAt: futureDate(15),
      graceEndsAt: futureDate(22),
      planSnapshot: enabledSnapshot,
    };
    assert.equal(
      evaluateSubscriptionFeatureAccess({
        subscription: activeSub,
        feature: "aiPrescriptionScanner",
        write: true,
        role: RoleEnum.STAFF,
      }).allowed,
      true,
    );

    // Grace period: both read & write allowed consistently
    const graceSub = {
      status: SubscriptionStatusEnum.ACTIVE,
      expiresAt: pastDate(2),
      graceEndsAt: futureDate(5),
      planSnapshot: enabledSnapshot,
    };
    const graceWrite = evaluateSubscriptionFeatureAccess({
      subscription: graceSub,
      feature: "aiPrescriptionScanner",
      write: true,
      role: RoleEnum.OWNER,
    });
    assert.equal(graceWrite.allowed, true);
    assert.equal(graceWrite.effectiveStatus, SubscriptionStatusEnum.GRACE_PERIOD);

    // Expired: read-only allowed, write blocked!
    const expiredSub = {
      status: SubscriptionStatusEnum.ACTIVE,
      expiresAt: pastDate(15),
      graceEndsAt: pastDate(8),
      planSnapshot: enabledSnapshot,
    };
    assert.equal(
      evaluateSubscriptionFeatureAccess({
        subscription: expiredSub,
        feature: "medicineProfitabilityAnalytics",
        write: false,
        role: RoleEnum.OWNER,
      }).allowed,
      true,
    );
    const expiredWrite = evaluateSubscriptionFeatureAccess({
      subscription: expiredSub,
      feature: "aiPrescriptionScanner",
      write: true,
      role: RoleEnum.OWNER,
    });
    assert.equal(expiredWrite.allowed, false);
    assert.equal(expiredWrite.code, "SUBSCRIPTION_EXPIRED");

    // Suspended: both read & write blocked!
    const suspendedSub = {
      status: SubscriptionStatusEnum.SUSPENDED,
      expiresAt: futureDate(30),
      graceEndsAt: futureDate(37),
      planSnapshot: enabledSnapshot,
    };
    assert.equal(
      evaluateSubscriptionFeatureAccess({
        subscription: suspendedSub,
        feature: "medicineProfitabilityAnalytics",
        write: false,
        role: RoleEnum.OWNER,
      }).allowed,
      false,
    );
  });

  it("3. keeps canUseAiPrescriptionScanner defaulting to true while preserving explicit false and layer independence", () => {
    assert.equal(DEFAULT_PERMISSION_MAP.canUseAiPrescriptionScanner, true);

    // Legacy staff doc missing the key -> resolves to catalog default (true)
    const legacyResolved = resolveEffectivePermissions({ canCreateSales: true });
    assert.equal(legacyResolved.canUseAiPrescriptionScanner, true);

    // Staff explicitly revoked by Owner -> stays strictly false
    const revokedResolved = resolveEffectivePermissions({
      canCreateSales: true,
      canUseAiPrescriptionScanner: false,
    });
    assert.equal(revokedResolved.canUseAiPrescriptionScanner, false);

    // Layer 2 requirePermission enforces explicit false even if Layer 1 plan enabled feature
    const permMw = requirePermission("canUseAiPrescriptionScanner");
    assert.throws(
      () =>
        permMw(
          { user: { role: RoleEnum.STAFF, permissions: revokedResolved } },
          {},
          () => {},
        ),
      (err) => err.cause?.status === 403,
    );

    let staffAllowed = false;
    permMw(
      { user: { role: RoleEnum.STAFF, permissions: legacyResolved } },
      {},
      () => {
        staffAllowed = true;
      },
    );
    assert.equal(staffAllowed, true);
  });

  it("4. syncPlanFeaturesToSubscribers updates active planSnapshots, logs audit event, and NEVER touches UserModel.permissions", async (t) => {
    const planId = new mongoose.Types.ObjectId();
    const adminId = new mongoose.Types.ObjectId();
    let subUpdateCall = null;
    let userUpdateCalled = false;
    let auditPayload = null;

    t.mock.method(SubscriptionPlanModel, "findById", () => ({
      lean: async () => ({
        _id: planId,
        code: "PRO",
        name: "Pro Plan",
        monthlyPrescriptionAiQuota: 150,
        features: {
          ocr: true,
          whatsapp: true,
          multiBranchAnalytics: true,
          aiPrescriptionScanner: true,
          medicineProfitabilityAnalytics: true,
        },
      }),
    }));

    t.mock.method(SubscriptionModel, "updateMany", async (filter, update) => {
      subUpdateCall = { filter, update };
      return { matchedCount: 3, modifiedCount: 3 };
    });

    t.mock.method(UserModel, "updateMany", async () => {
      userUpdateCalled = true;
      return { modifiedCount: 0 };
    });

    t.mock.method(ActivityLogModel, "create", async (docs) => {
      auditPayload = Array.isArray(docs) ? docs[0] : docs;
      return docs;
    });

    const result = await syncPlanFeaturesToSubscribers(
      planId,
      { reason: "Roll out AI Prescription & Profitability to PRO pharmacies" },
      { _id: adminId },
      "127.0.0.1",
    );

    assert.equal(result.affectedSubscriptionsCount, 3);
    assert.equal(result.monthlyPrescriptionAiQuota, 150);
    assert.equal(result.syncedFeatures.aiPrescriptionScanner, true);
    assert.equal(result.syncedFeatures.medicineProfitabilityAnalytics, true);
    assert.equal(userUpdateCalled, false, "Plan sync must NEVER modify employee permissions");
    assert.equal(subUpdateCall.filter.status, SubscriptionStatusEnum.ACTIVE);
    assert.equal(auditPayload.action, ActivityActionEnum.SUBSCRIPTION_PLAN_SYNCED);
  });

  it("5. validates plan schemas, sync confirmation literal, and auth protection on sync route", async () => {
    assert.equal(
      createPlanSchema("en").safeParse({
        headers: {},
        body: {
          name: "Enterprise",
          code: "ENT",
          priceMinor: 500000,
          durationDays: 30,
          maxBranches: 10,
          maxStaff: 50,
          monthlyOcrQuota: 300,
          monthlyPrescriptionAiQuota: 150,
          features: {
            ocr: true,
            aiPrescriptionScanner: true,
            medicineProfitabilityAnalytics: true,
          },
        },
      }).success,
      true,
    );

    assert.equal(
      updatePlanSchema("en").safeParse({
        headers: {},
        params: { id: "507f1f77bcf86cd799439011" },
        body: {
          monthlyPrescriptionAiQuota: 200,
          features: { aiPrescriptionScanner: false },
        },
      }).success,
      true,
    );

    // Sync endpoint MUST require explicit `confirm: true`
    assert.equal(
      syncPlanFeaturesSchema("en").safeParse({
        headers: {},
        params: { id: "507f1f77bcf86cd799439011" },
        body: { confirm: false },
      }).success,
      false,
    );
    assert.equal(
      syncPlanFeaturesSchema("en").safeParse({
        headers: {},
        params: { id: "507f1f77bcf86cd799439011" },
        body: { confirm: true, reason: "Enable PRO features" },
      }).success,
      true,
    );

    const app = createApp();
    const res = await request(app)
      .post("/subscriptions/plans/507f1f77bcf86cd799439011/sync-subscribers")
      .send({ confirm: true });
    assert.equal(res.status, 401);
  });
});
