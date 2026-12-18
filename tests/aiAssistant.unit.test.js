import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import {
  BranchStatusEnum,
  RoleEnum,
  StockStatusEnum,
  SubscriptionStatusEnum,
  UserStatusEnum,
} from "../src/common/enum/index.js";
import { hashSessionToken } from "../src/common/security/index.js";
import {
  MedicineBarcodeModel,
  MedicineModel,
  PharmacyStockModel,
  SessionModel,
  StaffPharmacyModel,
  SubscriptionModel,
  UserModel,
} from "../src/DB/models/index.js";
import { evaluateSubscriptionFeatureAccess } from "../src/middleware/subscription.middleware.js";
import {
  createPlanSchema,
  updatePlanSchema,
} from "../src/schema/subscription/subscription.schema.js";
import { buildEligibleWorkspaceCatalog } from "../src/modules/settings/workspaceVisibility.service.js";
import {
  AI_ASSISTANT_TOOL_DEFINITIONS,
  executeAssistantTool,
  resolveAuthorizedBranchScope,
  selectToolsForQuery,
} from "../src/modules/aiAssistant/aiAssistant.tools.js";
import { runAiAssistantTurn } from "../src/modules/aiAssistant/aiAssistant.provider.js";
import {
  deleteConversation,
  getConversationById,
  listConversations,
  sendChatMessage,
} from "../src/modules/aiAssistant/aiAssistant.service.js";

const app = createApp();

test("Subscription feature integration: Super Admin plan schemas, Layer-1 entitlement rules, and workspace catalog gating", () => {
  // 1. Plan schemas accept Super Admin toggling features.aiPharmacyAssistant
  const validCreate = createPlanSchema("0").safeParse({
    body: {
      name: "AI Pro",
      code: "AI_PRO",
      priceMinor: 250000,
      durationDays: 30,
      maxBranches: 5,
      maxStaff: 20,
      features: { aiPharmacyAssistant: true },
    },
    headers: {},
  });
  assert.equal(validCreate.success, true);
  assert.equal(validCreate.data.body.features.aiPharmacyAssistant, true);

  const validUpdate = updatePlanSchema("0").safeParse({
    params: { id: String(new mongoose.Types.ObjectId()) },
    body: { features: { aiPharmacyAssistant: false } },
    headers: {},
  });
  assert.equal(validUpdate.success, true);

  // 2. Paid opt-in feature: unsubscribed tenants are ALWAYS blocked
  assert.equal(
    evaluateSubscriptionFeatureAccess({
      subscription: null,
      feature: "aiPharmacyAssistant",
      role: RoleEnum.OWNER,
    }).allowed,
    false,
  );

  // 3. Active plan WITHOUT aiPharmacyAssistant -> blocked
  const baseSub = {
    status: SubscriptionStatusEnum.ACTIVE,
    expiresAt: new Date(Date.now() + 30 * 86_400_000),
    graceEndsAt: new Date(Date.now() + 37 * 86_400_000),
    planSnapshot: { features: { aiPharmacyAssistant: false } },
  };
  assert.equal(
    evaluateSubscriptionFeatureAccess({
      subscription: baseSub,
      feature: "aiPharmacyAssistant",
      role: RoleEnum.OWNER,
    }).code,
    "FEATURE_NOT_IN_PLAN",
  );

  // 4. Active plan WITH aiPharmacyAssistant -> allowed for Owner & Staff
  const enabledSub = {
    ...baseSub,
    planSnapshot: { features: { aiPharmacyAssistant: true } },
  };
  assert.equal(
    evaluateSubscriptionFeatureAccess({
      subscription: enabledSub,
      feature: "aiPharmacyAssistant",
      role: RoleEnum.OWNER,
    }).allowed,
    true,
  );
  assert.equal(
    evaluateSubscriptionFeatureAccess({
      subscription: enabledSub,
      feature: "aiPharmacyAssistant",
      role: RoleEnum.STAFF,
    }).allowed,
    true,
  );

  // 5. Suspended subscription -> strictly blocked even if plan has feature
  assert.equal(
    evaluateSubscriptionFeatureAccess({
      subscription: { ...enabledSub, status: SubscriptionStatusEnum.SUSPENDED },
      feature: "aiPharmacyAssistant",
      role: RoleEnum.OWNER,
    }).code,
    "SUBSCRIPTION_SUSPENDED",
  );

  // 6. Workspace catalog hides aiAssistant when plan excludes it and shows when included
  const hiddenCatalog = buildEligibleWorkspaceCatalog(baseSub, RoleEnum.OWNER);
  assert.equal(
    hiddenCatalog.navSections.some((i) => i.key === "aiAssistant"),
    false,
  );
  const shownCatalog = buildEligibleWorkspaceCatalog(enabledSub, RoleEnum.OWNER);
  assert.equal(
    shownCatalog.navSections.some((i) => i.key === "aiAssistant"),
    true,
  );
});

test("Controlled tools: read-only enforcement, branch scoping, inventory/pricing queries, and permission filtering", async () => {
  const ownerId = new mongoose.Types.ObjectId();
  const branchA = { _id: new mongoose.Types.ObjectId(), name: "Main Branch", status: BranchStatusEnum.ACTIVE };
  const branchB = { _id: new mongoose.Types.ObjectId(), name: "Downtown Branch", status: BranchStatusEnum.ACTIVE };

  const ownerUser = {
    _id: ownerId,
    ownerId,
    role: RoleEnum.OWNER,
    permissions: {},
  };
  const staffBranchAOnly = {
    _id: new mongoose.Types.ObjectId(),
    ownerId,
    role: RoleEnum.STAFF,
    assignedBranchIds: [String(branchA._id)],
    permissions: {
      canViewInventory: true,
      canSearchCrossBranch: false,
      canViewSalesHistory: true,
      canViewProfitReports: false,
      canManageSettings: false,
    },
  };

  // 1. No write tools exist in tool definitions; unknown/mutation tool calls are rejected as READ_ONLY_MODE
  for (const def of AI_ASSISTANT_TOOL_DEFINITIONS) {
    assert.equal(
      /^(create|update|delete|remove|edit|modify|adjust|set)_/i.test(def.name),
      false,
      `Tool ${def.name} must be strictly read-only`,
    );
  }
  const writeAttempt = await executeAssistantTool(
    "update_medicine_price",
    { medicineId: "123", price: 1 },
    { user: ownerUser, authorizedBranches: [branchA, branchB], tenantSettings: { currency: "EGP" } },
  );
  assert.equal(writeAttempt.allowed, false);
  assert.equal(writeAttempt.code, "READ_ONLY_MODE");

  // 2. Branch scope enforcement: Staff assigned to Branch A CANNOT access Branch B by ID or Name
  const staffBlockedById = resolveAuthorizedBranchScope(
    { branchId: String(branchB._id) },
    { user: staffBranchAOnly, authorizedBranches: [branchA] },
  );
  assert.equal(staffBlockedById.ok, false);
  assert.equal(staffBlockedById.error.code, "PERMISSION_DENIED");

  const staffBlockedByName = resolveAuthorizedBranchScope(
    { branchName: "Downtown Branch" },
    { user: staffBranchAOnly, authorizedBranches: [branchA] },
  );
  assert.equal(staffBlockedByName.ok, false);
  assert.equal(staffBlockedByName.error.code, "BRANCH_NOT_FOUND_OR_UNAUTHORIZED");

  // 3. Staff without canSearchCrossBranch cannot inspect other branches via includeOtherBranches
  const crossBranchDenied = await executeAssistantTool(
    "search_medicine_stock",
    { query: "Panadol", includeOtherBranches: true },
    { user: staffBranchAOnly, authorizedBranches: [branchA], tenantSettings: { currency: "EGP" } },
  );
  assert.equal(crossBranchDenied.allowed, false);
  assert.equal(crossBranchDenied.code, "PERMISSION_DENIED");

  // 4. Staff cannot access staff summary without canManageSettings
  const staffSummaryDenied = await executeAssistantTool(
    "get_staff_summary",
    {},
    { user: staffBranchAOnly, authorizedBranches: [branchA], tenantSettings: { currency: "EGP" } },
  );
  assert.equal(staffSummaryDenied.allowed, false);
  assert.equal(staffSummaryDenied.code, "PERMISSION_DENIED");

  // 5. Real inventory & pricing lookup for Panadol across Owner's branches (highest stock branch first)
  const panadolId = new mongoose.Types.ObjectId();
  const origBarcodeFind = MedicineBarcodeModel.find;
  const origMedFind = MedicineModel.find;
  const origStockFind = PharmacyStockModel.find;

  MedicineBarcodeModel.find = () => ({
    select: () => ({ limit: () => ({ lean: async () => [] }) }),
  });
  MedicineModel.find = () => ({
    select: () => ({
      limit: () => ({
        lean: async () => [
          {
            _id: panadolId,
            brandName: "Panadol Extra",
            brandNameAr: "بنادول اكسترا",
            genericName: "Paracetamol + Caffeine",
            dosageForm: "Tablet",
            strength: "500mg",
            manufacturer: "GSK",
            unitOfMeasure: "box",
            isStripBased: false,
            stripsPerPack: 1,
          },
        ],
      }),
    }),
  });
  PharmacyStockModel.find = (filter) => ({
    select: () => ({
      lean: async () => {
        const all = [
          {
            branchId: branchA._id,
            medicineId: panadolId,
            availableQuantity: 70,
            sellingPriceMinor: 4500,
            stockStatus: StockStatusEnum.IN_STOCK,
            nearestExpiryDate: new Date("2027-06-01"),
          },
          {
            branchId: branchB._id,
            medicineId: panadolId,
            availableQuantity: 30,
            sellingPriceMinor: 4500,
            stockStatus: StockStatusEnum.IN_STOCK,
            nearestExpiryDate: new Date("2027-09-01"),
          },
        ];
        const allowed = new Set((filter.branchId?.$in ?? []).map((x) => String(x)));
        return all.filter((r) => allowed.has(String(r.branchId)));
      },
    }),
  });

  try {
    const ownerRes = await executeAssistantTool(
      "search_medicine_stock",
      { query: "Panadol" },
      { user: ownerUser, authorizedBranches: [branchA, branchB], tenantSettings: { currency: "EGP" } },
    );
    assert.equal(ownerRes.allowed, true);
    assert.equal(ownerRes.found, true);
    assert.equal(ownerRes.matches[0].totalAcrossQueriedBranches.availablePacks, 100);
    assert.equal(ownerRes.matches[0].highestStockBranch.branchName, "Main Branch");
    assert.equal(ownerRes.matches[0].branches[0].sellingPriceMajor, 45);
    assert.equal(ownerRes.matches[0].branches.length, 2);

    // Same query as Staff assigned ONLY to Branch A sees ONLY Branch A (70 boxes)
    const staffRes = await executeAssistantTool(
      "search_medicine_stock",
      { query: "Panadol" },
      { user: staffBranchAOnly, authorizedBranches: [branchA], tenantSettings: { currency: "EGP" } },
    );
    assert.equal(staffRes.allowed, true);
    assert.equal(staffRes.matches[0].totalAcrossQueriedBranches.availablePacks, 70);
    assert.equal(staffRes.matches[0].branches.length, 1);
    assert.equal(staffRes.matches[0].branches[0].branchName, "Main Branch");
  } finally {
    MedicineBarcodeModel.find = origBarcodeFind;
    MedicineModel.find = origMedFind;
    PharmacyStockModel.find = origStockFind;
  }
});

test("Multi-turn tool-calling flow, conversation isolation between tenants/users, and AI timeout/error handling", async () => {
  const ownerA = {
    _id: new mongoose.Types.ObjectId(),
    ownerId: null,
    role: RoleEnum.OWNER,
    fullName: "Owner A",
  };
  ownerA.ownerId = ownerA._id;

  const ownerB = {
    _id: new mongoose.Types.ObjectId(),
    ownerId: null,
    role: RoleEnum.OWNER,
    fullName: "Owner B",
  };
  ownerB.ownerId = ownerB._id;

  const branchA = { _id: new mongoose.Types.ObjectId(), name: "Main Branch", status: BranchStatusEnum.ACTIVE };

  // In-memory conversation store
  const convStore = new Map();
  const convModel = {
    async create(doc) {
      const id = new mongoose.Types.ObjectId();
      const full = { _id: id, createdAt: new Date(), ...doc };
      convStore.set(String(id), full);
      return { toObject: () => full };
    },
    find(filter) {
      const rows = [...convStore.values()].filter(
        (c) =>
          String(c.ownerId) === String(filter.ownerId) &&
          String(c.userId) === String(filter.userId),
      );
      return {
        sort: () => ({
          skip: () => ({
            limit: () => ({
              select: () => ({ lean: async () => rows }),
            }),
          }),
        }),
      };
    },
    async countDocuments(filter) {
      return [...convStore.values()].filter(
        (c) =>
          String(c.ownerId) === String(filter.ownerId) &&
          String(c.userId) === String(filter.userId),
      ).length;
    },
    findOne(filter) {
      const hit = [...convStore.values()].find(
        (c) =>
          String(c._id) === String(filter._id) &&
          String(c.ownerId) === String(filter.ownerId) &&
          String(c.userId) === String(filter.userId),
      );
      return { lean: async () => hit ?? null };
    },
    findOneAndUpdate(filter, update) {
      const hit = [...convStore.values()].find(
        (c) =>
          String(c._id) === String(filter._id) &&
          String(c.ownerId) === String(filter.ownerId) &&
          String(c.userId) === String(filter.userId),
      );
      if (!hit) return { lean: async () => null };
      const next = { ...hit, ...(update.$set ?? {}) };
      convStore.set(String(hit._id), next);
      return { lean: async () => next };
    },
    findOneAndDelete(filter) {
      const hit = [...convStore.values()].find(
        (c) =>
          String(c._id) === String(filter._id) &&
          String(c.ownerId) === String(filter.ownerId) &&
          String(c.userId) === String(filter.userId),
      );
      if (!hit) return { lean: async () => null };
      convStore.delete(String(hit._id));
      return { lean: async () => hit };
    },
  };

  // Simulated Gemini client that requests `get_pharmacy_overview` on call 1, then replies on call 2
  let modelCallNum = 0;
  const fakeGeminiClient = {
    models: {
      async generateContent() {
        modelCallNum += 1;
        if (modelCallNum === 1) {
          return {
            functionCalls: [{ name: "get_pharmacy_overview", args: {} }],
            candidates: [
              {
                content: {
                  parts: [{ functionCall: { name: "get_pharmacy_overview", args: {} } }],
                },
              },
            ],
          };
        }
        return {
          text: "Your pharmacy 'Al-Shifa Pharmacy' has 1 active branch: Main Branch (Currency: EGP).",
          functionCalls: [],
        };
      },
    },
  };

  const deps = {
    conversationModel: convModel,
    pharmacyModel: {
      find: () => ({
        sort: () => ({ select: () => ({ lean: async () => [branchA] }) }),
      }),
    },
    getTenantSettings: async () => ({
      businessName: "Al-Shifa Pharmacy",
      currency: "EGP",
      timezone: "Africa/Cairo",
      slowStockDays: 60,
      expiryAlertDays: [30, 60, 90],
    }),
    logActivity: async () => {},
    aiClientOverride: fakeGeminiClient,
  };

  const turn1 = await sendChatMessage(
    { message: "Summarize my pharmacy branches", language: "en" },
    ownerA,
    "127.0.0.1",
    deps,
  );
  assert.ok(turn1.conversationId);
  assert.deepEqual(turn1.toolsUsed, ["get_pharmacy_overview"]);
  assert.match(turn1.reply, /Al-Shifa Pharmacy/);

  // Owner A can list and read their own conversation
  const listA = await listConversations({}, ownerA, deps);
  assert.equal(listA.data.length, 1);
  const convA = await getConversationById(turn1.conversationId, ownerA, deps);
  assert.equal(convA.messages.length, 2);

  // Tenant B CANNOT read, continue, or delete Tenant A's conversation!
  await assert.rejects(
    () => getConversationById(turn1.conversationId, ownerB, deps),
    (err) => err?.cause?.status === 404,
  );
  await assert.rejects(
    () =>
      sendChatMessage(
        { conversationId: turn1.conversationId, message: "Leak tenant A data" },
        ownerB,
        "127.0.0.1",
        deps,
      ),
    (err) => err?.cause?.status === 404,
  );
  await assert.rejects(
    () => deleteConversation(turn1.conversationId, ownerB, "127.0.0.1", deps),
    (err) => err?.cause?.status === 404,
  );

  // Owner A deletes their own conversation cleanly
  const delRes = await deleteConversation(turn1.conversationId, ownerA, "127.0.0.1", deps);
  assert.equal(delRes.deleted, true);

  // Provider timeout -> 504 AI_PROVIDER_TIMEOUT; rate-limit -> 429 AI_PROVIDER_RATE_LIMITED
  await assert.rejects(
    () =>
      runAiAssistantTurn({
        systemPrompt: "sys",
        userMessage: "hi",
        toolDefinitions: [],
        executeTool: async () => ({}),
        timeoutMs: 120,
        totalTimeoutMs: 150,
        clientOverride: {
          models: {
            generateContent: () => new Promise((r) => setTimeout(r, 400)),
          },
        },
      }),
    (err) => err?.cause?.status === 504 && err?.cause?.code === "AI_PROVIDER_TIMEOUT",
  );

  await assert.rejects(
    () =>
      runAiAssistantTurn({
        systemPrompt: "sys",
        userMessage: "hi",
        toolDefinitions: [],
        executeTool: async () => ({}),
        clientOverride: {
          models: {
            generateContent: async () => {
              const e = new Error("429 rate limit exceeded");
              e.status = 429;
              throw e;
            },
          },
        },
      }),
    (err) => err?.cause?.status === 429 && err?.cause?.code === "AI_PROVIDER_RATE_LIMITED",
  );
});

test("HTTP /ai-assistant enforces auth (401), Super Admin block (403), subscription plan feature gate (403), and staff permission gate (403)", async () => {
  const ownerEnabledId = new mongoose.Types.ObjectId();
  const ownerDisabledId = new mongoose.Types.ObjectId();
  const staffBlockedId = new mongoose.Types.ObjectId();
  const adminId = new mongoose.Types.ObjectId();

  const tokens = {
    ownerEnabled: "ai-owner-enabled",
    ownerDisabled: "ai-owner-disabled",
    staffBlocked: "ai-staff-blocked",
    admin: "ai-super-admin",
  };
  const tokenMap = new Map([
    [hashSessionToken(tokens.ownerEnabled), ownerEnabledId],
    [hashSessionToken(tokens.ownerDisabled), ownerDisabledId],
    [hashSessionToken(tokens.staffBlocked), staffBlockedId],
    [hashSessionToken(tokens.admin), adminId],
  ]);

  const userMap = new Map([
    [
      String(ownerEnabledId),
      new UserModel({
        _id: ownerEnabledId,
        fullName: "Enabled Owner",
        email: "ai-en@test.com",
        passwordHash: "x",
        role: RoleEnum.OWNER,
        ownerId: ownerEnabledId,
        status: UserStatusEnum.ACTIVE,
      }).toObject(),
    ],
    [
      String(ownerDisabledId),
      new UserModel({
        _id: ownerDisabledId,
        fullName: "Basic Plan Owner",
        email: "ai-dis@test.com",
        passwordHash: "x",
        role: RoleEnum.OWNER,
        ownerId: ownerDisabledId,
        status: UserStatusEnum.ACTIVE,
      }).toObject(),
    ],
    [
      String(staffBlockedId),
      new UserModel({
        _id: staffBlockedId,
        fullName: "Blocked Staff",
        email: "ai-staff@test.com",
        passwordHash: "x",
        role: RoleEnum.STAFF,
        ownerId: ownerEnabledId,
        geofenceEnabled: false,
        permissions: { canUseAiAssistant: false },
        status: UserStatusEnum.ACTIVE,
      }).toObject(),
    ],
    [
      String(adminId),
      new UserModel({
        _id: adminId,
        fullName: "Super Admin",
        email: "ai-admin@test.com",
        passwordHash: "x",
        role: RoleEnum.SUPER_ADMIN,
        status: UserStatusEnum.ACTIVE,
      }).toObject(),
    ],
  ]);

  const origSessionFindOne = SessionModel.findOne;
  const origSessionUpdateOne = SessionModel.updateOne;
  const origUserFindById = UserModel.findById;
  const origStaffPharmacyFind = StaffPharmacyModel.find;
  const origSubFindOne = SubscriptionModel.findOne;

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 3600_000);

  SessionModel.findOne = (filter) => ({
    lean: async () => {
      const uid = tokenMap.get(filter?.sessionTokenHash);
      if (!uid) return null;
      return {
        _id: new mongoose.Types.ObjectId(),
        userId: uid,
        sessionTokenHash: filter.sessionTokenHash,
        lastActivityAt: now,
        expiresAt,
      };
    },
  });
  SessionModel.updateOne = async () => ({ acknowledged: true });
  StaffPharmacyModel.find = () => ({
    select: () => ({ lean: async () => [] }),
    lean: async () => [],
  });
  UserModel.findById = (id) => ({
    lean: async () => userMap.get(String(id)) ?? null,
    select: () => ({ lean: async () => userMap.get(String(id)) ?? null }),
  });
  SubscriptionModel.findOne = (filter) => ({
    sort: () => ({
      lean: async () => {
        const enabled = String(filter?.ownerId) === String(ownerEnabledId);
        return {
          ownerId: filter.ownerId,
          status: SubscriptionStatusEnum.ACTIVE,
          expiresAt: new Date(Date.now() + 20 * 86_400_000),
          graceEndsAt: new Date(Date.now() + 27 * 86_400_000),
          planSnapshot: { features: { aiPharmacyAssistant: enabled } },
        };
      },
    }),
  });

  try {
    // 1. Unauthenticated -> 401
    assert.equal((await request(app).get("/ai-assistant/status")).status, 401);

    // 2. Super Admin -> 403
    const adminRes = await request(app)
      .get("/ai-assistant/status")
      .set("Authorization", `Bearer ${tokens.admin}`);
    assert.equal(adminRes.status, 403);

    // 3. Owner on package WITHOUT aiPharmacyAssistant -> 403 FEATURE_NOT_IN_PLAN
    const disabledRes = await request(app)
      .post("/ai-assistant/chat")
      .set("Authorization", `Bearer ${tokens.ownerDisabled}`)
      .send({ message: "What were today's sales?" });
    assert.equal(disabledRes.status, 403);
    assert.equal(disabledRes.body?.issues?.code, "FEATURE_NOT_IN_PLAN");

    // 4. Staff with canUseAiAssistant: false -> 403
    const staffBlockedRes = await request(app)
      .post("/ai-assistant/chat")
      .set("Authorization", `Bearer ${tokens.staffBlocked}`)
      .send({ message: "How many Panadol boxes?" });
    assert.equal(staffBlockedRes.status, 403);
  } finally {
    SessionModel.findOne = origSessionFindOne;
    SessionModel.updateOne = origSessionUpdateOne;
    UserModel.findById = origUserFindById;
    StaffPharmacyModel.find = origStaffPharmacyFind;
    SubscriptionModel.findOne = origSubFindOne;
  }
});

test("Performance optimization & diagnostics: selective tool routing, parallel tool execution, memoization, DB timeout handling, thinkingConfig fallback, and zero history corruption on timeout", async () => {
  // 1. Selective tool routing narrows tool declarations for focused questions & keeps full set for follow-ups
  const invTools = selectToolsForQuery("How many boxes of Panadol are available and what is the selling price?");
  assert.ok(invTools.length < AI_ASSISTANT_TOOL_DEFINITIONS.length);
  assert.ok(invTools.some((t) => t.name === "search_medicine_stock"));
  assert.equal(invTools.some((t) => t.name === "get_customers_summary"), false);

  const salesTools = selectToolsForQuery("What were today's sales?");
  assert.ok(salesTools.length < AI_ASSISTANT_TOOL_DEFINITIONS.length);
  assert.ok(salesTools.some((t) => t.name === "get_sales_summary"));

  const followUpTools = selectToolsForQuery("Which branch has the highest?", { hasHistory: true });
  assert.equal(followUpTools.length, AI_ASSISTANT_TOOL_DEFINITIONS.length);

  // 2. Parallel tool execution + duplicate tool-call memoization within one round
  let execCount = 0;
  let round = 0;
  const multiToolResult = await runAiAssistantTurn({
    systemPrompt: "sys",
    userMessage: "Compare today's sales and Panadol stock",
    toolDefinitions: AI_ASSISTANT_TOOL_DEFINITIONS,
    executeTool: async (name, args) => {
      execCount += 1;
      await new Promise((r) => setTimeout(r, 40));
      return { allowed: true, tool: name, args };
    },
    clientOverride: {
      models: {
        async generateContent() {
          round += 1;
          if (round === 1) {
            return {
              functionCalls: [
                { name: "search_medicine_stock", args: { query: "Panadol" } },
                { name: "get_sales_summary", args: { period: "today" } },
                // Duplicate identical call in same turn must hit memo cache!
                { name: "search_medicine_stock", args: { query: "Panadol" } },
              ],
            };
          }
          return { text: "Panadol: 100 boxes. Today's sales: 12,500 EGP.", functionCalls: [] };
        },
      },
    },
  });
  assert.equal(execCount, 2, "Identical tool call must be memoized within the same turn");
  assert.deepEqual(multiToolResult.toolsUsed, ["search_medicine_stock", "get_sales_summary"]);
  assert.ok(multiToolResult.diagnostics.toolsTotalMs < 150, "Tools must execute in parallel");

  // 3. Generic 400 INVALID_ARGUMENT (e.g. Gemini 3.5 rejecting thinkingBudget without naming "thinking")
  // gracefully retries without thinkingConfig and succeeds
  let sawThinkingConfig = false;
  let retriedWithoutThinking = false;
  const thinkingFallbackRes = await runAiAssistantTurn({
    systemPrompt: "sys",
    userMessage: "Hello",
    toolDefinitions: [],
    executeTool: async () => ({}),
    thinkingBudget: 0,
    clientOverride: {
      models: {
        async generateContent({ config }) {
          if (config?.thinkingConfig) {
            sawThinkingConfig = true;
            const err = new Error(
              '{"error":{"code":400,"message":"Request contains an invalid argument.","status":"INVALID_ARGUMENT"}}',
            );
            err.status = 400;
            throw err;
          }
          retriedWithoutThinking = true;
          return { text: "Hello! How can I help?", functionCalls: [] };
        },
      },
    },
  });
  assert.equal(sawThinkingConfig, true);
  assert.equal(retriedWithoutThinking, true);
  assert.equal(thinkingFallbackRes.reply, "Hello! How can I help?");

  // 3b. Distinct error classification: 404 -> AI_MODEL_NOT_AVAILABLE, 401 -> AI_PROVIDER_AUTH_ERROR (with key redaction)
  await assert.rejects(
    () =>
      runAiAssistantTurn({
        systemPrompt: "sys",
        userMessage: "Hi",
        toolDefinitions: [],
        executeTool: async () => ({}),
        clientOverride: {
          models: {
            async generateContent() {
              const err = new Error(
                '{"error":{"code":404,"message":"This model is no longer available","status":"NOT_FOUND"}}',
              );
              err.status = 404;
              throw err;
            },
          },
        },
      }),
    (err) =>
      err?.cause?.status === 503 &&
      err?.cause?.code === "AI_MODEL_NOT_AVAILABLE" &&
      err?.aiDiagnostics?.providerHttpStatus === 404 &&
      err?.aiDiagnostics?.providerErrorStatus === "NOT_FOUND",
  );

  await assert.rejects(
    () =>
      runAiAssistantTurn({
        systemPrompt: "sys",
        userMessage: "Hi",
        toolDefinitions: [],
        executeTool: async () => ({}),
        clientOverride: {
          models: {
            async generateContent() {
              const err = new Error("401 API_KEY_INVALID for AQ.secretTokenValue1234567890");
              err.status = 401;
              throw err;
            },
          },
        },
      }),
    (err) =>
      err?.cause?.status === 503 &&
      err?.cause?.code === "AI_PROVIDER_AUTH_ERROR" &&
      err?.aiDiagnostics?.providerHttpStatus === 401 &&
      !String(err?.aiDiagnostics?.providerErrorMessage ?? "").includes("AQ.secretTokenValue"),
  );

  // 4. Database timeout inside tool execution surfaces clean 503 AI_DATABASE_TIMEOUT & does NOT corrupt history
  const ownerId = new mongoose.Types.ObjectId();
  const ownerUser = { _id: ownerId, ownerId, role: RoleEnum.OWNER, fullName: "Dr. Perf" };
  const convDocs = new Map();
  const timings = [];
  const convModel = {
    async create(d) {
      const id = new mongoose.Types.ObjectId();
      const doc = { _id: id, createdAt: new Date(), ...d };
      convDocs.set(String(id), doc);
      return { toObject: () => doc };
    },
    findOne: (f) => ({ lean: async () => convDocs.get(String(f._id)) ?? null }),
    findOneAndUpdate: (f, u) => ({
      lean: async () => {
        const cur = convDocs.get(String(f._id));
        if (!cur) return null;
        const next = { ...cur, ...(u.$set ?? {}) };
        convDocs.set(String(f._id), next);
        return next;
      },
    }),
  };

  let dbTimeoutRound = 0;
  await assert.rejects(
    () =>
      sendChatMessage(
        { message: "What were today's sales?", language: "en" },
        ownerUser,
        "127.0.0.1",
        {
          conversationModel: convModel,
          pharmacyModel: {
            find: () => ({
              sort: () => ({
                select: () => ({
                  lean: async () => [{ _id: new mongoose.Types.ObjectId(), name: "Main", status: "active" }],
                }),
              }),
            }),
          },
          getTenantSettings: async () => ({
            businessName: "Perf Pharmacy",
            currency: "EGP",
            timezone: "Africa/Cairo",
            slowStockDays: 60,
            expiryAlertDays: [30, 60, 90],
          }),
          logActivity: async () => {},
          executeAssistantTool: async () => ({
            allowed: false,
            code: "DATABASE_TIMEOUT",
            message: "The database query for this tool timed out.",
          }),
          aiClientOverride: {
            models: {
              async generateContent() {
                dbTimeoutRound += 1;
                if (dbTimeoutRound === 1) {
                  return { functionCalls: [{ name: "get_sales_summary", args: { period: "today" } }] };
                }
                return { text: "unreachable" };
              },
            },
          },
          onTiming: (t) => timings.push(t),
        },
      ),
    (err) => err?.cause?.status === 503 && err?.cause?.code === "AI_DATABASE_TIMEOUT",
  );
  assert.equal(convDocs.size, 0, "Database timeout must NOT create a corrupted conversation");
  assert.equal(timings.length, 1);
  assert.equal(timings[0].status, "AI_DATABASE_TIMEOUT");
  assert.equal(typeof timings[0].totalMs, "number");

  // 5. Follow-up question preserves existing conversation & logs full stage timings (zero secrets/PII)
  let okCalls = 0;
  const followUpDeps = {
    conversationModel: convModel,
    pharmacyModel: {
      find: () => ({
        sort: () => ({
          select: () => ({
            lean: async () => [{ _id: new mongoose.Types.ObjectId(), name: "Main", status: "active" }],
          }),
        }),
      }),
    },
    getTenantSettings: async () => ({
      businessName: "Perf Pharmacy",
      currency: "EGP",
      timezone: "Africa/Cairo",
      slowStockDays: 60,
      expiryAlertDays: [30, 60, 90],
    }),
    logActivity: async () => {},
    aiClientOverride: {
      models: {
        async generateContent() {
          okCalls += 1;
          return { text: `Grounded answer #${okCalls}`, functionCalls: [] };
        },
      },
    },
    onTiming: (t) => timings.push(t),
  };

  const first = await sendChatMessage(
    { message: "How many boxes of Panadol?", language: "en" },
    ownerUser,
    "127.0.0.1",
    followUpDeps,
  );
  const second = await sendChatMessage(
    { conversationId: first.conversationId, message: "Which branch has the most?", language: "en" },
    ownerUser,
    "127.0.0.1",
    followUpDeps,
  );
  assert.equal(second.conversationId, first.conversationId);
  assert.equal(convDocs.get(first.conversationId).messages.length, 4);

  // Provider timeout on a follow-up turn must NOT append duplicate or orphan messages to existing conversation!
  await assert.rejects(
    () =>
      sendChatMessage(
        { conversationId: first.conversationId, message: "Slow follow-up" },
        ownerUser,
        "127.0.0.1",
        {
          ...followUpDeps,
          timeoutMs: 110,
          totalTimeoutMs: 130,
          aiClientOverride: {
            models: {
              generateContent: () => new Promise((r) => setTimeout(r, 350)),
            },
          },
        },
      ),
    (err) => err?.cause?.status === 504 && err?.cause?.code === "AI_PROVIDER_TIMEOUT",
  );
  assert.equal(
    convDocs.get(first.conversationId).messages.length,
    4,
    "Timeout on follow-up must leave existing conversation history completely intact",
  );
});
