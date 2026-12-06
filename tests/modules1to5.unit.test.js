import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildRemovalReasonText,
  mapRemovalReasonToAdjustmentType,
  planBatchDeductions,
  resolveRemovalBaseUnits,
} from "../src/modules/inventory/stockRemoval.helper.js";
import { evaluateSubscriptionFeatureAccess } from "../src/middleware/subscription.middleware.js";
import {
  buildEligibleWorkspaceCatalog,
  validateAndSanitizeWorkspacePatch,
} from "../src/modules/settings/workspaceVisibility.service.js";
import { computeTransferReceiptPlan } from "../src/modules/inventory/transfer.helper.js";
import {
  parseActiveIngredients,
  scoreClinicalSimilarity,
} from "../src/modules/sale/posSmartSearch.service.js";
import {
  BatchStatusEnum,
  RoleEnum,
  StockAdjustmentTypeEnum,
  SubscriptionStatusEnum,
  TransferStatusEnum,
} from "../src/common/enum/index.js";

describe("Module 1 — Controlled Stock Removal Helpers", () => {
  it("converts pack and strip quantities accurately and blocks strip unit on non-strip medicines", () => {
    const packRes = resolveRemovalBaseUnits({
      quantity: 3,
      unitType: "pack",
      isStripBased: true,
      stripsPerPack: 4,
    });
    assert.equal(packRes.baseQuantity, 12);
    assert.equal(packRes.resolvedUnitType, "pack");

    const stripRes = resolveRemovalBaseUnits({
      quantity: 5,
      unitType: "strip",
      isStripBased: true,
      stripsPerPack: 4,
    });
    assert.equal(stripRes.baseQuantity, 5);

    assert.throws(
      () =>
        resolveRemovalBaseUnits({
          quantity: 2,
          unitType: "strip",
          isStripBased: false,
          stripsPerPack: 1,
        }),
      /not configured for strip-level inventory/,
    );
  });

  it("enforces mandatory explanation for 'other' reason and maps adjustment types", () => {
    assert.throws(
      () => buildRemovalReasonText({ reasonCategory: "other", reason: "" }),
      /detailed explanation is required/i,
    );
    const txt = buildRemovalReasonText({
      reasonCategory: "other",
      reason: "Broken bottle during shelf cleaning",
    });
    assert.match(txt, /Broken bottle/);
    assert.equal(
      mapRemovalReasonToAdjustmentType("damaged"),
      StockAdjustmentTypeEnum.DAMAGED,
    );
    assert.equal(
      mapRemovalReasonToAdjustmentType("expired"),
      StockAdjustmentTypeEnum.EXPIRED,
    );
    assert.equal(
      mapRemovalReasonToAdjustmentType("physical_correction"),
      StockAdjustmentTypeEnum.PHYSICAL_CORRECTION,
    );
  });

  it("deducts active batches in FEFO order and rejects over-removal (no negative stock)", () => {
    const today = new Date("2026-06-01T00:00:00Z");
    const batches = [
      {
        _id: "b2",
        batchNumber: "B-LATER",
        expiryDate: new Date("2027-01-01T00:00:00Z"),
        remainingQuantity: 10,
        effectiveUnitCostMinor: 2000,
        status: BatchStatusEnum.ACTIVE,
      },
      {
        _id: "b1",
        batchNumber: "B-SOONER",
        expiryDate: new Date("2026-09-01T00:00:00Z"),
        remainingQuantity: 4,
        effectiveUnitCostMinor: 1500,
        status: BatchStatusEnum.ACTIVE,
      },
    ];

    const res = planBatchDeductions({
      batches,
      removeQty: 6,
      reasonCategory: "damaged",
      todayStart: today,
    });
    assert.equal(res.canFulfill, true);
    assert.equal(res.plan.length, 2);
    assert.equal(res.plan[0].batchNumber, "B-SOONER");
    assert.equal(res.plan[0].quantity, 4);
    assert.equal(res.plan[1].batchNumber, "B-LATER");
    assert.equal(res.plan[1].quantity, 2);
    assert.equal(
      res.plan[0].totalCostMinor + res.plan[1].totalCostMinor,
      4 * 1500 + 2 * 2000,
    );

    const over = planBatchDeductions({
      batches,
      removeQty: 20,
      reasonCategory: "damaged",
      todayStart: today,
    });
    assert.equal(over.canFulfill, false);
    assert.equal(over.shortfall, 6);
  });

  it("prioritizes expired batches when removing expired stock", () => {
    const today = new Date("2026-06-01T00:00:00Z");
    const batches = [
      {
        _id: "bActive",
        batchNumber: "ACTIVE-1",
        expiryDate: new Date("2027-01-01T00:00:00Z"),
        remainingQuantity: 10,
        effectiveUnitCostMinor: 1000,
        status: BatchStatusEnum.ACTIVE,
      },
      {
        _id: "bExp",
        batchNumber: "EXP-1",
        expiryDate: new Date("2026-05-01T00:00:00Z"),
        remainingQuantity: 5,
        effectiveUnitCostMinor: 900,
        status: BatchStatusEnum.EXPIRED,
      },
    ];

    const res = planBatchDeductions({
      batches,
      removeQty: 5,
      reasonCategory: "expired",
      todayStart: today,
    });
    assert.equal(res.canFulfill, true);
    assert.equal(res.plan.length, 1);
    assert.equal(res.plan[0].batchNumber, "EXP-1");
    assert.equal(res.plan[0].isExpiredBatch, true);
  });
});

describe("Module 2 — Subscription-Controlled Inventory Forecasting", () => {
  const futureDate = new Date(Date.now() + 30 * 86_400_000);

  it("allows legacy subscriptions where inventoryForecasting key is undefined", () => {
    const decision = evaluateSubscriptionFeatureAccess({
      subscription: {
        status: SubscriptionStatusEnum.ACTIVE,
        expiresAt: futureDate,
        graceEndsAt: futureDate,
        planSnapshot: { features: { ocr: true } },
      },
      feature: "inventoryForecasting",
      write: false,
      role: RoleEnum.OWNER,
    });
    assert.equal(decision.allowed, true);
  });

  it("blocks access when plan explicitly disables inventoryForecasting", () => {
    const decision = evaluateSubscriptionFeatureAccess({
      subscription: {
        status: SubscriptionStatusEnum.ACTIVE,
        expiresAt: futureDate,
        graceEndsAt: futureDate,
        planSnapshot: { features: { inventoryForecasting: false } },
      },
      feature: "inventoryForecasting",
      write: false,
      role: RoleEnum.OWNER,
    });
    assert.equal(decision.allowed, false);
    assert.equal(decision.code, "FEATURE_NOT_IN_PLAN");
  });

  it("allows read and blocks write when subscription is expired even if feature is included", () => {
    const past = new Date(Date.now() - 10 * 86_400_000);
    const readDec = evaluateSubscriptionFeatureAccess({
      subscription: {
        status: SubscriptionStatusEnum.ACTIVE,
        expiresAt: past,
        graceEndsAt: past,
        planSnapshot: { features: { inventoryForecasting: true } },
      },
      feature: "inventoryForecasting",
      write: false,
      role: RoleEnum.OWNER,
    });
    assert.equal(readDec.allowed, true);

    const writeDec = evaluateSubscriptionFeatureAccess({
      subscription: {
        status: SubscriptionStatusEnum.ACTIVE,
        expiresAt: past,
        graceEndsAt: past,
        planSnapshot: { features: { inventoryForecasting: true } },
      },
      feature: "inventoryForecasting",
      write: true,
      role: RoleEnum.OWNER,
    });
    assert.equal(writeDec.allowed, false);
    assert.equal(writeDec.code, "SUBSCRIPTION_EXPIRED");
  });
});

describe("Module 3 — Owner Workspace Visibility Customization", () => {
  const futureDate = new Date(Date.now() + 30 * 86_400_000);

  it("filters catalog widgets by active subscription entitlements", () => {
    const restrictedSub = {
      status: SubscriptionStatusEnum.ACTIVE,
      expiresAt: futureDate,
      graceEndsAt: futureDate,
      planSnapshot: {
        features: {
          inventoryForecasting: false,
          medicineProfitabilityAnalytics: false,
        },
      },
    };
    const cat = buildEligibleWorkspaceCatalog(restrictedSub, RoleEnum.OWNER);
    const widgetKeys = cat.dashboardWidgets.map((w) => w.key);
    assert.equal(widgetKeys.includes("predictiveAlerts"), false);
    assert.equal(widgetKeys.includes("profitableMedicines"), false);
    assert.equal(widgetKeys.includes("kpis"), true);
  });

  it("forbids hiding essential sections or subscription-ineligible widgets", () => {
    const sub = {
      status: SubscriptionStatusEnum.ACTIVE,
      expiresAt: futureDate,
      graceEndsAt: futureDate,
      planSnapshot: {
        features: {
          inventoryForecasting: false,
          medicineProfitabilityAnalytics: true,
        },
      },
    };

    assert.throws(
      () =>
        validateAndSanitizeWorkspacePatch(
          { hiddenNavSections: ["settings"] },
          { subscription: sub, role: RoleEnum.OWNER },
        ),
      /Essential section 'settings' cannot be hidden/,
    );

    assert.throws(
      () =>
        validateAndSanitizeWorkspacePatch(
          { hiddenDashboardWidgets: ["predictiveAlerts"] },
          { subscription: sub, role: RoleEnum.OWNER },
        ),
      /not available under your current subscription plan/,
    );

    const ok = validateAndSanitizeWorkspacePatch(
      {
        hiddenNavSections: ["expenses", "reports"],
        hiddenDashboardWidgets: ["profitableMedicines"],
        navOrder: ["pos", "inventory", "transfers"],
      },
      { subscription: sub, role: RoleEnum.OWNER },
    );
    assert.deepEqual(ok.hiddenNavSections, ["expenses", "reports"]);
    assert.deepEqual(ok.hiddenDashboardWidgets, ["profitableMedicines"]);
    assert.deepEqual(ok.navOrder, ["pos", "inventory", "transfers"]);
  });
});

describe("Module 4 — Branch Transfer Partial Receiving & Discrepancy Logic", () => {
  const baseTransferItems = [
    {
      medicineId: "med1",
      medicineNameSnapshot: "Augmentin 1g",
      quantity: 100,
      dispatchedQuantity: 100,
      receivedQuantity: 0,
      discrepancyQuantity: 0,
      batchAllocations: [
        {
          batchId: "b1",
          batchNumber: "AUG-01",
          expiryDate: new Date("2027-03-01T00:00:00Z"),
          quantity: 60,
          receivedQuantity: 0,
          effectiveUnitCostMinor: 4000,
        },
        {
          batchId: "b2",
          batchNumber: "AUG-02",
          expiryDate: new Date("2027-08-01T00:00:00Z"),
          quantity: 40,
          receivedQuantity: 0,
          effectiveUnitCostMinor: 4200,
        },
      ],
    },
  ];

  it("handles partial receiving (95 of 100) keeping remaining 5 explicitly open", () => {
    const plan = computeTransferReceiptPlan({
      transferItems: baseTransferItems,
      existingDiscrepancies: [],
      receiptInputs: [{ medicineId: "med1", receivedQuantity: 95 }],
    });
    assert.equal(plan.nextStatus, TransferStatusEnum.PARTIALLY_RECEIVED);
    assert.equal(plan.itemPlans[0].receivedNow, 95);
    assert.equal(plan.itemPlans[0].remainingAfter, 5);
    assert.equal(plan.itemPlans[0].batchReceives.length, 2);
    assert.equal(plan.itemPlans[0].batchReceives[0].quantity, 60);
    assert.equal(plan.itemPlans[0].batchReceives[1].quantity, 35);
  });

  it("tracks missing/damaged discrepancies explicitly and prevents over-receiving", () => {
    const plan = computeTransferReceiptPlan({
      transferItems: baseTransferItems,
      existingDiscrepancies: [],
      receiptInputs: [
        {
          medicineId: "med1",
          receivedQuantity: 95,
          damagedQuantity: 3,
          missingQuantity: 2,
          discrepancyReason: "3 crushed boxes and 2 missing in carton",
        },
      ],
    });
    assert.equal(plan.nextStatus, TransferStatusEnum.PARTIALLY_RECEIVED);
    assert.equal(plan.newDiscrepancies.length, 1);
    assert.equal(plan.newDiscrepancies[0].damagedQuantity, 3);
    assert.equal(plan.newDiscrepancies[0].missingQuantity, 2);

    assert.throws(
      () =>
        computeTransferReceiptPlan({
          transferItems: baseTransferItems,
          existingDiscrepancies: [],
          receiptInputs: [{ medicineId: "med1", receivedQuantity: 101 }],
        }),
      /exceeds remaining unreceived stock/,
    );
  });

  it("marks transfer completed only when 100% received with zero open discrepancies", () => {
    const plan = computeTransferReceiptPlan({
      transferItems: baseTransferItems,
      existingDiscrepancies: [],
      receiptInputs: [{ medicineId: "med1", receivedQuantity: 100 }],
    });
    assert.equal(plan.nextStatus, TransferStatusEnum.COMPLETED);
    assert.equal(plan.hasRemainingUnits, false);
    assert.equal(plan.hasOpenDiscrepancies, false);
  });
});

describe("Module 5 — Smart Reference Medicine Search Clinical Matching", () => {
  it("parses single and combination active ingredients across EN/AR", () => {
    assert.deepEqual(
      parseActiveIngredients("Paracetamol 500mg + Caffeine 65 mg"),
      ["caffeine", "paracetamol"],
    );
    assert.deepEqual(
      parseActiveIngredients("أموكسيسيللين و حمض الكلافولانيك"),
      ["اموكسيسيللين", "حمض الكلافولانيك"],
    );
  });

  it("matches by active ingredient and accurately distinguishes strength and dosage form", () => {
    const reference = {
      nameEn: "Panadol Extra 500mg",
      activeIngredient: "Paracetamol + Caffeine",
      strength: "500 mg",
      dosageForm: "Tablets",
    };

    const exactEquivalent = scoreClinicalSimilarity(reference, {
      brandName: "Abimol Extra",
      activeIngredient: "Paracetamol + Caffeine",
      concentration: "500mg",
      dosageForm: "Tablet",
    });
    assert.equal(exactEquivalent.isSimilar, true);
    assert.equal(exactEquivalent.sameActiveIngredient, true);
    assert.equal(exactEquivalent.sameStrength, true);
    assert.equal(exactEquivalent.sameDosageForm, true);

    const diffStrengthForm = scoreClinicalSimilarity(reference, {
      brandName: "Cetal Syrup",
      activeIngredient: "Paracetamol",
      concentration: "250mg/5ml",
      dosageForm: "Syrup",
    });
    assert.equal(diffStrengthForm.isSimilar, true);
    assert.equal(diffStrengthForm.sameStrength, false);
    assert.equal(diffStrengthForm.sameDosageForm, false);
    assert.ok(exactEquivalent.score > diffStrengthForm.score);

    const unrelated = scoreClinicalSimilarity(reference, {
      brandName: "Panadol-Like Unrelated Name",
      activeIngredient: "Ibuprofen",
      concentration: "500mg",
      dosageForm: "Tablet",
    });
    assert.equal(unrelated.isSimilar, false);
  });
});
