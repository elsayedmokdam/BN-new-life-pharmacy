import {
  ActivityActionEnum,
  BranchStatusEnum,
  isBranchScopedRole,
  RoleEnum,
} from "../../common/enum/index.js";
import {
  ForbiddenException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import {
  buildMeta,
  parsePagination,
  toObjectId,
} from "../../common/utils/index.js";
import {
  AI_ASSISTANT_MAX_HISTORY_MESSAGES,
  NODE_ENV,
} from "../../config.js";
import {
  AiConversationModel,
  PharmacyModel,
} from "../../DB/models/index.js";
import { getTenantSettings } from "../settings/settings.service.js";
import {
  buildAssistantSystemPrompt,
  isAiAssistantProviderConfigured,
  runAiAssistantTurn,
} from "./aiAssistant.provider.js";
import {
  executeAssistantTool,
  selectToolsForQuery,
} from "./aiAssistant.tools.js";

const MAX_STORED_MESSAGES = 60;

const assertTenantUser = (user) => {
  if (
    !user ||
    !user.ownerId ||
    ![RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF].includes(user.role)
  ) {
    throw ForbiddenException({
      message:
        "AI Pharmacy Assistant is available only to pharmacy owners and authorized pharmacy staff.",
    });
  }
  if (
    isBranchScopedRole(user.role) &&
    user.permissions?.canUseAiAssistant === false
  ) {
    throw ForbiddenException({
      message: "You do not have permission to use the AI Pharmacy Assistant.",
    });
  }
};

const loadAuthorizedBranches = async (user, deps = {}) => {
  const pharmacyModel = deps.pharmacyModel ?? PharmacyModel;
  const ownerId = toObjectId(user.ownerId);

  const filter = { ownerId, status: BranchStatusEnum.ACTIVE };
  if (isBranchScopedRole(user.role)) {
    const assigned = (user.assignedBranchIds ?? []).map((id) => toObjectId(id));
    if (!assigned.length) return [];
    filter._id = { $in: assigned };
  }

  return pharmacyModel
    .find(filter)
    .sort({ createdAt: 1 })
    .select("_id name status address")
    .lean();
};

const deriveConversationTitle = (message) => {
  const clean = String(message ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "New Conversation";
  return clean.length > 80 ? `${clean.slice(0, 77)}...` : clean;
};

const serializeConversationSummary = (doc) => ({
  _id: String(doc._id),
  title: doc.title,
  messageCount: Array.isArray(doc.messages) ? doc.messages.length : 0,
  lastMessageAt: doc.lastMessageAt
    ? new Date(doc.lastMessageAt).toISOString()
    : null,
  createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : null,
});

const serializeConversationFull = (doc) => ({
  _id: String(doc._id),
  title: doc.title,
  lastMessageAt: doc.lastMessageAt
    ? new Date(doc.lastMessageAt).toISOString()
    : null,
  createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : null,
  messages: (doc.messages ?? []).map((m) => ({
    role: m.role,
    content: m.content,
    toolsUsed: m.toolsUsed ?? [],
    createdAt: m.createdAt ? new Date(m.createdAt).toISOString() : null,
  })),
});

export const getAssistantStatus = async (user, deps = {}) => {
  assertTenantUser(user);
  const getSettings = deps.getTenantSettings ?? getTenantSettings;
  const [tenantSettings, authorizedBranches] = await Promise.all([
    getSettings(user.ownerId),
    loadAuthorizedBranches(user, deps),
  ]);

  return {
    available: true,
    providerConfigured: isAiAssistantProviderConfigured(),
    readOnly: true,
    role: user.role,
    branchScopeMode:
      user.role === RoleEnum.OWNER ? "account_wide" : "assigned_branches",
    pharmacyName:
      tenantSettings.commercialName || tenantSettings.businessName || "Pharmacy",
    currency: tenantSettings.currency,
    authorizedBranches: authorizedBranches.map((b) => ({
      _id: String(b._id),
      name: b.name,
      status: b.status,
    })),
  };
};

export const listConversations = async (query, user, deps = {}) => {
  assertTenantUser(user);
  const convModel = deps.conversationModel ?? AiConversationModel;
  const { page, limit, skip } = parsePagination(query, { maxLimit: 50 });

  const filter = {
    ownerId: toObjectId(user.ownerId),
    userId: toObjectId(user._id),
  };

  const [rows, total] = await Promise.all([
    convModel
      .find(filter)
      .sort({ lastMessageAt: -1 })
      .skip(skip)
      .limit(limit)
      .select("title messages lastMessageAt createdAt")
      .lean(),
    convModel.countDocuments(filter),
  ]);

  return {
    count: rows.length,
    data: rows.map(serializeConversationSummary),
    meta: buildMeta({ page, limit, total }),
  };
};

export const getConversationById = async (id, user, deps = {}) => {
  assertTenantUser(user);
  const convModel = deps.conversationModel ?? AiConversationModel;
  const doc = await convModel
    .findOne({
      _id: toObjectId(id),
      ownerId: toObjectId(user.ownerId),
      userId: toObjectId(user._id),
    })
    .lean();

  if (!doc) {
    throw NotFoundException({ message: "Conversation not found" });
  }
  return serializeConversationFull(doc);
};

export const deleteConversation = async (id, user, ip, deps = {}) => {
  assertTenantUser(user);
  const convModel = deps.conversationModel ?? AiConversationModel;
  const audit = deps.logActivity ?? logActivity;

  const deleted = await convModel
    .findOneAndDelete({
      _id: toObjectId(id),
      ownerId: toObjectId(user.ownerId),
      userId: toObjectId(user._id),
    })
    .lean();

  if (!deleted) {
    throw NotFoundException({ message: "Conversation not found" });
  }

  await audit({
    userId: user._id,
    ownerId: user.ownerId,
    action: ActivityActionEnum.AI_CONVERSATION_DELETED,
    entityType: "ai_conversation",
    entityId: deleted._id,
    ip,
  });

  return { deleted: true, _id: String(deleted._id) };
};

export const sendChatMessage = async (body, user, ip, deps = {}) => {
  const reqStart = Date.now();
  assertTenantUser(user);
  const convModel = deps.conversationModel ?? AiConversationModel;
  const getSettings = deps.getTenantSettings ?? getTenantSettings;
  const runTurn = deps.runAiAssistantTurn ?? runAiAssistantTurn;
  const toolExec = deps.executeAssistantTool ?? executeAssistantTool;
  const audit = deps.logActivity ?? logActivity;
  const now = deps.now ?? new Date();
  const requestId = deps.requestId ?? null;

  const ownerId = toObjectId(user.ownerId);
  const userId = toObjectId(user._id);

  // Parallel context resolution: tenant settings + authorized branches + optional conversation history
  const tContextStart = Date.now();
  const [tenantSettings, authorizedBranches, existingConversation] =
    await Promise.all([
      getSettings(ownerId),
      loadAuthorizedBranches(user, deps),
      body.conversationId
        ? convModel
            .findOne({
              _id: toObjectId(body.conversationId),
              ownerId,
              userId,
            })
            .lean()
        : Promise.resolve(null),
    ]);
  const contextAndHistoryMs = Date.now() - tContextStart;

  // Independently validate optional selected branchId against live authorized branches
  let selectedBranch = null;
  if (body.branchId) {
    selectedBranch =
      authorizedBranches.find((b) => String(b._id) === String(body.branchId)) ??
      null;
    if (!selectedBranch) {
      throw ForbiddenException({
        message: "You are not authorized to query the selected branch.",
      });
    }
  }

  if (body.conversationId && !existingConversation) {
    throw NotFoundException({ message: "Conversation not found" });
  }

  const recentHistory = (existingConversation?.messages ?? []).slice(
    -AI_ASSISTANT_MAX_HISTORY_MESSAGES,
  );

  const selectedTools = selectToolsForQuery(body.message, {
    hasHistory: recentHistory.length > 0,
  });

  const pharmacyName =
    tenantSettings.commercialName || tenantSettings.businessName || "Pharmacy";
  const systemPrompt = buildAssistantSystemPrompt({
    pharmacyName,
    currency: tenantSettings.currency,
    timezone: tenantSettings.timezone,
    userRole: user.role,
    authorizedBranches,
    selectedBranchName: selectedBranch?.name ?? null,
    preferredLanguage: body.language ?? "ar",
    todayIso: now.toISOString().slice(0, 10),
  });

  const toolContext = {
    user,
    tenantSettings,
    authorizedBranches,
    selectedBranchId: selectedBranch ? String(selectedBranch._id) : null,
    ...(deps.dbTimeoutMs ? { dbTimeoutMs: deps.dbTimeoutMs } : {}),
  };

  const emitTiming = (timing) => {
    if (typeof deps.onTiming === "function") {
      deps.onTiming(timing);
    } else if (NODE_ENV !== "test") {
      console.info(JSON.stringify({ event: "ai_assistant_chat_timing", ...timing }));
    }
  };

  let turnResult;
  try {
    turnResult = await runTurn({
      systemPrompt,
      historyMessages: recentHistory,
      userMessage: body.message,
      toolDefinitions: selectedTools,
      executeTool: (name, args) => toolExec(name, args, toolContext),
      ...(deps.timeoutMs ? { timeoutMs: deps.timeoutMs } : {}),
      ...(deps.totalTimeoutMs ? { totalTimeoutMs: deps.totalTimeoutMs } : {}),
      clientOverride: deps.aiClientOverride ?? null,
    });
  } catch (err) {
    const diag = err?.aiDiagnostics ?? {};
    emitTiming({
      requestId,
      status: err?.cause?.code || err?.cause?.issues?.code || "ERROR",
      httpStatus: err?.cause?.status ?? 500,
      role: user.role,
      contextAndHistoryMs,
      toolsSelectedCount: selectedTools.length,
      modelUsed: diag.failedModel ?? null,
      failedStage: diag.failedStage ?? null,
      providerHttpStatus: diag.providerHttpStatus ?? null,
      providerErrorStatus: diag.providerErrorStatus ?? null,
      providerErrorMessage: diag.providerErrorMessage ?? null,
      providerRounds: diag.providerRounds ?? 0,
      providerTotalMs: diag.providerTotalMs ?? 0,
      toolsTotalMs: diag.toolsTotalMs ?? 0,
      attemptedModels: diag.attemptedModels ?? [],
      totalMs: Date.now() - reqStart,
    });
    throw err;
  }

  const userMsgDoc = {
    role: "user",
    content: body.message,
    toolsUsed: [],
    createdAt: now,
  };
  const assistantMsgDoc = {
    role: "assistant",
    content: turnResult.reply,
    toolsUsed: turnResult.toolsUsed ?? [],
    createdAt: new Date(),
  };

  const tPersistStart = Date.now();
  let savedConv;
  if (existingConversation) {
    const nextMessages = [
      ...(existingConversation.messages ?? []),
      userMsgDoc,
      assistantMsgDoc,
    ].slice(-MAX_STORED_MESSAGES);
    savedConv = await convModel
      .findOneAndUpdate(
        { _id: existingConversation._id, ownerId, userId },
        {
          $set: {
            messages: nextMessages,
            lastMessageAt: assistantMsgDoc.createdAt,
          },
        },
        { new: true },
      )
      .lean();
  } else {
    const created = await convModel.create({
      ownerId,
      userId,
      userRole: user.role,
      title: deriveConversationTitle(body.message),
      messages: [userMsgDoc, assistantMsgDoc],
      lastMessageAt: assistantMsgDoc.createdAt,
    });
    savedConv = created?.toObject ? created.toObject() : created;
  }
  const persistMs = Date.now() - tPersistStart;

  // Metadata-only audit log (never stores raw sensitive business answers in activity log)
  await audit({
    userId,
    ownerId,
    branchId: selectedBranch?._id ?? null,
    action: ActivityActionEnum.AI_ASSISTANT_QUERY,
    entityType: "ai_conversation",
    entityId: savedConv._id,
    newValues: {
      toolsUsed: assistantMsgDoc.toolsUsed,
      branchScope: selectedBranch ? selectedBranch.name : "all_authorized",
    },
    ip,
  });

  emitTiming({
    requestId,
    status: "ok",
    httpStatus: 200,
    role: user.role,
    contextAndHistoryMs,
    toolsSelectedCount: selectedTools.length,
    modelUsed: turnResult.diagnostics?.modelUsed ?? null,
    providerRounds: turnResult.diagnostics?.providerRounds ?? 0,
    providerTotalMs: turnResult.diagnostics?.providerTotalMs ?? 0,
    toolsTotalMs: turnResult.diagnostics?.toolsTotalMs ?? 0,
    toolsCount: assistantMsgDoc.toolsUsed.length,
    toolsUsed: assistantMsgDoc.toolsUsed,
    persistMs,
    totalMs: Date.now() - reqStart,
  });

  return {
    conversationId: String(savedConv._id),
    title: savedConv.title,
    reply: assistantMsgDoc.content,
    toolsUsed: assistantMsgDoc.toolsUsed,
    branchScope: selectedBranch
      ? selectedBranch.name
      : user.role === RoleEnum.OWNER
        ? "all_branches"
        : "assigned_branches",
    createdAt: assistantMsgDoc.createdAt.toISOString(),
  };
};
