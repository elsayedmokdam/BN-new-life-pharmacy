import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import {
  SubscriptionPlanModel,
  SettingModel,
} from "../src/DB/models/index.js";
import {
  createPlanSchema,
  updatePlanSchema,
} from "../src/schema/subscription/subscription.schema.js";
import { serializePublicPlan } from "../src/modules/subscription/subscription.service.js";

const app = createApp();

test("Public Pricing Plans: Zod schemas accept public presentation & annual fields while preserving backward compatibility", () => {
  // Backward-compatible minimal legacy payload still passes
  const legacy = createPlanSchema("0").safeParse({
    body: {
      name: "Starter",
      code: "STARTER",
      priceMinor: 150000,
      durationDays: 30,
      maxBranches: 1,
      maxStaff: 5,
    },
    headers: {},
  });
  assert.equal(legacy.success, true);

  // Full enhanced public plan payload passes
  const full = createPlanSchema("0").safeParse({
    body: {
      name: "Growth",
      nameAr: "باقة النمو",
      code: "GROWTH",
      description: "Built for multi-branch pharmacies",
      descriptionAr: "مصممة للصيدليات متعددة الفروع",
      targetCustomer: "2-5 branch pharmacies",
      targetCustomerAr: "الصيدليات من فرعين إلى 5 فروع",
      priceMinor: 300000,
      annualPriceMinor: 3000000,
      annualDurationDays: 365,
      setupFeeMinor: 0,
      durationDays: 30,
      maxBranches: 5,
      maxStaff: 25,
      monthlyOcrQuota: 400,
      monthlyPrescriptionAiQuota: 300,
      features: {
        ocr: true,
        multiBranchAnalytics: true,
        inventoryForecasting: true,
        aiPrescriptionScanner: true,
        medicineProfitabilityAnalytics: true,
        aiPharmacyAssistant: true,
      },
      isPublic: true,
      displayOrder: 2,
      isRecommended: true,
      supportLevel: "priority",
      highlights: ["Priority ticket SLA", "Full AI suite"],
      highlightsAr: ["أولوية الدعم الفني", "جميع أدوات الذكاء الاصطناعي"],
      limitations: ["Up to 5 branches"],
      limitationsAr: ["حتى 5 فروع"],
    },
    headers: {},
  });
  assert.equal(full.success, true);
  assert.equal(full.data.body.isRecommended, true);
  assert.equal(full.data.body.annualPriceMinor, 3000000);

  // Update schema allows clearing annualPriceMinor to null & hiding a plan
  const hidePatch = updatePlanSchema("0").safeParse({
    params: { id: String(new mongoose.Types.ObjectId()) },
    body: {
      isPublic: false,
      annualPriceMinor: null,
      displayOrder: 5,
    },
    headers: {},
  });
  assert.equal(hidePatch.success, true);
});

test("Public Pricing Plans: serializePublicPlan computes annual savings and strips private admin fields", () => {
  const dto = serializePublicPlan(
    {
      _id: new mongoose.Types.ObjectId(),
      name: "Pro",
      nameAr: "الباقة الاحترافية",
      code: "PRO",
      description: "Full AI pharmacy suite",
      priceMinor: 300000, // 3,000 EGP / 30 days (~36,500 EGP/yr)
      annualPriceMinor: 2920000, // 29,200 EGP / 365 days -> 20% savings
      annualDurationDays: 365,
      currency: "EGP",
      durationDays: 30,
      maxBranches: 5,
      maxStaff: 25,
      monthlyOcrQuota: 500,
      monthlyPrescriptionAiQuota: 300,
      monthlyWhatsappQuota: 500,
      features: {
        ocr: true,
        whatsapp: true,
        multiBranchAnalytics: true,
        inventoryForecasting: true,
        aiPrescriptionScanner: true,
        medicineProfitabilityAnalytics: true,
        aiPharmacyAssistant: true,
      },
      isPublic: true,
      displayOrder: 2,
      isRecommended: true,
      supportLevel: "priority",
      status: "active",
      createdBy: new mongoose.Types.ObjectId(), // MUST NOT leak
      internalNotes: "secret admin note", // MUST NOT leak
    },
    { whatsappEnabled: false },
  );

  assert.equal(dto.code, "PRO");
  assert.equal(dto.nameAr, "الباقة الاحترافية");
  assert.equal(dto.isRecommended, true);
  assert.equal(dto.annualSavingsPercent, 20);
  assert.equal(dto.annualSavingsMinor, 730000);
  assert.equal("createdBy" in dto, false);
  assert.equal("internalNotes" in dto, false);
  assert.equal("monthlyWhatsappQuota" in dto, false);
});

test("HTTP GET /subscriptions/public/plans & /:code return only active public ordered plans without auth and hide inactive/hidden plans", async () => {
  const starterId = new mongoose.Types.ObjectId();
  const proId = new mongoose.Types.ObjectId();
  const hiddenId = new mongoose.Types.ObjectId();
  const archivedId = new mongoose.Types.ObjectId();

  const mockPlans = [
    {
      _id: proId,
      name: "Pro",
      nameAr: "احترافية",
      code: "PRO",
      description: "Multi-branch + AI",
      priceMinor: 400000,
      annualPriceMinor: 4000000,
      annualDurationDays: 365,
      currency: "EGP",
      durationDays: 30,
      maxBranches: 5,
      maxStaff: 30,
      monthlyOcrQuota: 400,
      monthlyPrescriptionAiQuota: 300,
      features: {
        ocr: true,
        multiBranchAnalytics: true,
        inventoryForecasting: true,
        aiPrescriptionScanner: true,
        medicineProfitabilityAnalytics: true,
        aiPharmacyAssistant: true,
      },
      isPublic: true,
      displayOrder: 2,
      isRecommended: true,
      supportLevel: "priority",
      status: "active",
      createdBy: new mongoose.Types.ObjectId(),
    },
    {
      _id: starterId,
      name: "Starter",
      nameAr: "البداية",
      code: "STARTER",
      description: "Single branch",
      priceMinor: 150000,
      currency: "EGP",
      durationDays: 30,
      maxBranches: 1,
      maxStaff: 5,
      monthlyOcrQuota: 100,
      monthlyPrescriptionAiQuota: 0,
      features: {
        ocr: true,
        multiBranchAnalytics: false,
        inventoryForecasting: true,
        aiPrescriptionScanner: false,
        medicineProfitabilityAnalytics: false,
        aiPharmacyAssistant: false,
      },
      isPublic: true,
      displayOrder: 1,
      isRecommended: false,
      supportLevel: "standard",
      status: "active",
      createdBy: new mongoose.Types.ObjectId(),
    },
    {
      _id: hiddenId,
      name: "Secret VIP",
      code: "VIP_HIDDEN",
      priceMinor: 900000,
      currency: "EGP",
      durationDays: 30,
      maxBranches: 50,
      maxStaff: 200,
      isPublic: false,
      displayOrder: 0,
      status: "active",
    },
    {
      _id: archivedId,
      name: "Legacy Archived",
      code: "OLD_ARCHIVED",
      priceMinor: 50000,
      currency: "EGP",
      durationDays: 30,
      maxBranches: 1,
      maxStaff: 3,
      isPublic: true,
      displayOrder: 0,
      status: "archived",
    },
  ];

  const origFind = SubscriptionPlanModel.find;
  const origFindOne = SubscriptionPlanModel.findOne;
  const origSettingFindOne = SettingModel.findOne;
  const origSettingFindOneAndUpdate = SettingModel.findOneAndUpdate;

  SubscriptionPlanModel.find = (filter) => ({
    sort: () => ({
      lean: async () =>
        mockPlans
          .filter((p) => {
            if (filter?.status && p.status !== filter.status) return false;
            if (filter?.isPublic?.$ne === false && p.isPublic === false) {
              return false;
            }
            return true;
          })
          .sort(
            (a, b) =>
              (a.displayOrder ?? 0) - (b.displayOrder ?? 0) ||
              a.priceMinor - b.priceMinor,
          ),
    }),
  });

  SubscriptionPlanModel.findOne = (filter) => ({
    lean: async () => {
      const ors = filter?.$or ?? [];
      return (
        mockPlans.find((p) => {
          if (filter?.status && p.status !== filter.status) return false;
          if (filter?.isPublic?.$ne === false && p.isPublic === false) {
            return false;
          }
          return ors.some(
            (c) =>
              (c.code && p.code === c.code) ||
              (c._id && String(p._id) === String(c._id)),
          );
        }) ?? null
      );
    },
  });

  const platformDoc = {
    scope: "platform",
    subscriptionGraceDays: 10,
    currency: "EGP",
  };
  SettingModel.findOne = () => ({
    session: () => ({ lean: async () => platformDoc }),
    lean: async () => platformDoc,
  });
  SettingModel.findOneAndUpdate = () => ({
    lean: async () => platformDoc,
  });

  try {
    // 1. Public list succeeds without auth, respects displayOrder (STARTER #1 then PRO #2), excludes hidden & archived
    const listRes = await request(app).get("/subscriptions/public/plans");
    assert.equal(listRes.status, 200);
    const { plans, policy } = listRes.body.data;
    assert.equal(plans.length, 2);
    assert.equal(plans[0].code, "STARTER");
    assert.equal(plans[1].code, "PRO");
    assert.equal(plans[1].isRecommended, true);
    assert.equal("createdBy" in plans[0], false);
    assert.equal(policy.subscriptionGraceDays, 10);

    // 2. Public detail by case-insensitive code returns sanitized plan
    const detailRes = await request(app).get("/subscriptions/public/plans/pro");
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.data.plan.code, "PRO");
    assert.equal(detailRes.body.data.plan.features.aiPharmacyAssistant, true);

    // 3. Hidden plan returns 404 publicly
    const hiddenRes = await request(app).get(
      "/subscriptions/public/plans/VIP_HIDDEN",
    );
    assert.equal(hiddenRes.status, 404);

    // 4. Archived plan returns 404 publicly
    const archivedRes = await request(app).get(
      "/subscriptions/public/plans/OLD_ARCHIVED",
    );
    assert.equal(archivedRes.status, 404);
  } finally {
    SubscriptionPlanModel.find = origFind;
    SubscriptionPlanModel.findOne = origFindOne;
    SettingModel.findOne = origSettingFindOne;
    SettingModel.findOneAndUpdate = origSettingFindOneAndUpdate;
  }
});
