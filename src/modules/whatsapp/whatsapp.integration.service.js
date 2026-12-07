/**
 * Multi-Tenant WhatsApp Cloud API Integration Service.
 *
 * Manages:
 * - Official Meta Embedded Signup onboarding (CSRF state generation + verification,
 *   OAuth code exchange, WABA & phone number validation, webhook subscription)
 * - Encrypted credential persistence (AES-256-GCM; NEVER exposed in responses or logs)
 * - Connection status, verification/refresh, disconnect, reconnect
 * - Per-tenant approved template configuration & Meta template sync
 * - Tenant message logs & Super Admin read-only platform overview
 */
import {
  CORS_ORIGINS,
  WHATSAPP_APP_ID,
  WHATSAPP_APP_SECRET,
  WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID,
} from "../../config.js";
import {
  ActivityActionEnum,
  RoleEnum,
  WhatsappConnectionStatusEnum,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from "../../common/exceptions/index.js";
import {
  decryptWhatsappToken,
  encryptWhatsappToken,
  hashSessionToken,
  randomToken,
} from "../../common/security/encryption.security.js";
import { logActivity } from "../../common/services/activity.service.js";
import { buildMeta, parsePagination } from "../../common/utils/index.js";
import {
  SettingModel,
  UserModel,
  WhatsappIntegrationModel,
  WhatsappMessageLogModel,
  WhatsappOAuthStateModel,
} from "../../DB/models/index.js";
import {
  exchangeEmbeddedSignupCode,
  fetchPhoneNumberDetails,
  fetchWabaPhoneNumbers,
  fetchWabaTemplates,
  getGraphVersion,
  inspectDebugTokenWabaIds,
  MetaWhatsAppApiError,
  subscribeAppToWaba,
} from "./whatsapp.metaClient.js";

const OAUTH_STATE_TTL_MS = 15 * 60 * 1000;
const LOCALHOST_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Validates an optional OAuth `redirectUri` against configured trusted `CORS_ORIGINS`.
 * - Returns `null` when omitted (standard Meta JS SDK `FB.login` flow omits `redirect_uri`).
 * - Rejects untrusted origins, non-HTTPS remote URLs, fragments, or embedded credentials.
 * - Preserves the exact original string (including trailing slash if any) because Meta
 *   validates `redirect_uri` byte-for-byte.
 */
export const validateEmbeddedSignupRedirectUri = (
  rawRedirectUri,
  allowedOrigins = CORS_ORIGINS,
) => {
  if (rawRedirectUri === undefined || rawRedirectUri === null) {
    return null;
  }
  const trimmed = String(rawRedirectUri).trim();
  if (!trimmed) {
    return null;
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw BadRequestException({
      message: "Invalid OAuth redirectUri format",
    });
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw BadRequestException({
      message: "OAuth redirectUri must use http or https",
    });
  }
  if (parsed.protocol === "http:" && !LOCALHOST_HOSTS.has(parsed.hostname)) {
    throw BadRequestException({
      message: "OAuth redirectUri must use https outside localhost",
    });
  }
  if (parsed.hash || parsed.username || parsed.password) {
    throw BadRequestException({
      message: "OAuth redirectUri must not contain fragments or credentials",
    });
  }

  const normalizedAllowed = new Set();
  for (const origin of allowedOrigins ?? []) {
    try {
      normalizedAllowed.add(new URL(String(origin).trim()).origin);
    } catch {
      /* ignore malformed CORS_ORIGINS entries */
    }
  }

  if (!normalizedAllowed.has(parsed.origin)) {
    throw BadRequestException({
      message:
        "Untrusted OAuth redirectUri origin. The redirect origin must be listed in CORS_ORIGINS.",
    });
  }

  return trimmed;
};

/**
 * Explicit whitelist serializer — guarantees `encryptedAccessToken` is NEVER returned.
 */
export const serializeWhatsappIntegration = (doc) => {
  if (!doc) {
    return {
      connected: false,
      provider: "meta",
      connectionStatus: WhatsappConnectionStatusEnum.DISCONNECTED,
      wabaId: null,
      phoneNumberId: null,
      displayPhoneNumber: "",
      verifiedName: "",
      qualityRating: "",
      webhookSubscribed: false,
      connectedAt: null,
      disconnectedAt: null,
      lastVerifiedAt: null,
      tokenExpiresAt: null,
      lastError: "",
      lastErrorCode: "",
      lastErrorAt: null,
      templates: [],
    };
  }

  return {
    _id: doc._id ? String(doc._id) : undefined,
    tenantId: doc.ownerId ? String(doc.ownerId) : undefined,
    connected: doc.connectionStatus === WhatsappConnectionStatusEnum.CONNECTED,
    provider: doc.provider || "meta",
    connectionStatus:
      doc.connectionStatus || WhatsappConnectionStatusEnum.DISCONNECTED,
    wabaId: doc.wabaId ?? null,
    phoneNumberId: doc.phoneNumberId ?? null,
    displayPhoneNumber: doc.displayPhoneNumber || "",
    verifiedName: doc.verifiedName || "",
    qualityRating: doc.qualityRating || "",
    webhookSubscribed: Boolean(doc.webhookSubscribed),
    connectedAt: doc.connectedAt ?? null,
    disconnectedAt: doc.disconnectedAt ?? null,
    lastVerifiedAt: doc.lastVerifiedAt ?? null,
    tokenExpiresAt: doc.tokenExpiresAt ?? null,
    lastError: doc.lastError || "",
    lastErrorCode: doc.lastErrorCode || "",
    lastErrorAt: doc.lastErrorAt ?? null,
    templates: (doc.templates ?? []).map((tpl) => ({
      eventType: tpl.eventType,
      templateName: tpl.templateName,
      languageCode: tpl.languageCode || "ar",
      category: tpl.category || "UTILITY",
      enabled: tpl.enabled !== false,
    })),
    createdAt: doc.createdAt ?? null,
    updatedAt: doc.updatedAt ?? null,
  };
};

export const getEmbeddedSignupPublicConfig = () => {
  const missingConfig = [];
  if (!WHATSAPP_APP_ID) missingConfig.push("WHATSAPP_APP_ID");
  if (!WHATSAPP_APP_SECRET) missingConfig.push("WHATSAPP_APP_SECRET");
  if (!WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID) {
    missingConfig.push("WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID");
  }
  return {
    configured: missingConfig.length === 0,
    appId: WHATSAPP_APP_ID || "",
    configId: WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID || "",
    graphApiVersion: getGraphVersion(),
    missingConfig,
  };
};

/**
 * Step 1 of Meta Embedded Signup:
 * Issues a single-use, 15-minute CSRF OAuth `state` bound strictly to the authenticated tenant.
 */
export const startEmbeddedSignup = async (
  user,
  deps = {},
) => {
  if (!user?.ownerId || user.role !== RoleEnum.OWNER) {
    throw ForbiddenException({
      message: "Only the Pharmacy Owner can connect WhatsApp Business",
    });
  }
  const stateModel = deps.stateModel ?? WhatsappOAuthStateModel;
  const rawState = randomToken(32);
  const stateHash = hashSessionToken(`wa-oauth:${rawState}`);
  const expiresAt = new Date(Date.now() + OAUTH_STATE_TTL_MS);

  await stateModel.create({
    stateHash,
    ownerId: user.ownerId,
    userId: user._id,
    expiresAt,
  });

  return {
    ...getEmbeddedSignupPublicConfig(),
    state: rawState,
    stateExpiresAt: expiresAt.toISOString(),
  };
};

/**
 * Step 2 of Meta Embedded Signup:
 * Validates CSRF `state`, exchanges the Meta authorization `code` server-side,
 * validates WABA + phone number ownership, subscribes WABA webhooks, encrypts the token
 * with AES-256-GCM, and saves the tenant's isolated WhatsApp integration.
 */
export const completeEmbeddedSignup = async (
  { code, state, wabaId = "", phoneNumberId = "", redirectUri = null },
  user,
  ip = null,
  deps = {},
) => {
  if (!user?.ownerId || user.role !== RoleEnum.OWNER) {
    throw ForbiddenException({
      message: "Only the Pharmacy Owner can connect WhatsApp Business",
    });
  }

  const stateModel = deps.stateModel ?? WhatsappOAuthStateModel;
  const integrationModel = deps.integrationModel ?? WhatsappIntegrationModel;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const appId = deps.appId ?? WHATSAPP_APP_ID;
  const appSecret = deps.appSecret ?? WHATSAPP_APP_SECRET;
  const apiVersion = deps.apiVersion ?? getGraphVersion();
  const allowedOrigins = deps.allowedOrigins ?? CORS_ORIGINS;
  const auditFn = deps.logActivity ?? logActivity;

  // Validate optional redirectUri against trusted origins before consuming CSRF state
  const validatedRedirectUri = validateEmbeddedSignupRedirectUri(
    redirectUri,
    allowedOrigins,
  );

  // 1. Atomically consume single-use CSRF state bound strictly to req.user.ownerId
  const stateHash = hashSessionToken(`wa-oauth:${state}`);
  const consumedState = await stateModel.findOneAndUpdate(
    {
      stateHash,
      ownerId: user.ownerId,
      userId: user._id,
      consumedAt: null,
      expiresAt: { $gt: new Date() },
    },
    { $set: { consumedAt: new Date() } },
    { new: true },
  );

  if (!consumedState) {
    throw BadRequestException({
      message:
        "Invalid or expired WhatsApp authorization session. Please restart Embedded Signup.",
    });
  }

  try {
    // 2. Exchange Meta authorization code for Business Access Token (server-side only!)
    const tokenRes = await exchangeEmbeddedSignupCode({
      code,
      redirectUri: validatedRedirectUri,
      appId,
      appSecret,
      apiVersion,
      fetchImpl,
    });

    // 3. Validate WABA & phone number metadata with Meta Graph API
    let resolvedPhoneId = String(phoneNumberId ?? "").trim();
    let resolvedWabaId = String(wabaId ?? "").trim();
    let phoneMeta = null;

    // Fallback: if postMessage session info wasn't captured, inspect granted WABAs via /debug_token
    if (!resolvedPhoneId && !resolvedWabaId) {
      const grantedWabaIds = await inspectDebugTokenWabaIds({
        accessToken: tokenRes.accessToken,
        appId,
        appSecret,
        apiVersion,
        fetchImpl,
      });
      if (grantedWabaIds.length > 0) {
        resolvedWabaId = grantedWabaIds[0];
      }
    }

    if (resolvedPhoneId) {
      phoneMeta = await fetchPhoneNumberDetails({
        phoneNumberId: resolvedPhoneId,
        accessToken: tokenRes.accessToken,
        apiVersion,
        fetchImpl,
      });
    }

    if (!phoneMeta && resolvedWabaId) {
      const numbers = await fetchWabaPhoneNumbers({
        wabaId: resolvedWabaId,
        accessToken: tokenRes.accessToken,
        apiVersion,
        fetchImpl,
      });
      if (!numbers.length) {
        throw BadRequestException({
          message:
            "No registered WhatsApp Business phone numbers were found in the selected WABA",
        });
      }
      phoneMeta = numbers[0];
      resolvedPhoneId = String(phoneMeta.id);
    }

    if (!resolvedPhoneId || !phoneMeta) {
      throw BadRequestException({
        message:
          "Could not verify a WhatsApp Business phone number from Meta Embedded Signup",
      });
    }

    // 4. Enforce unique ownership of phoneNumberId across tenants
    const ownedByOtherTenant = await integrationModel
      .findOne({
        phoneNumberId: resolvedPhoneId,
        ownerId: { $ne: user.ownerId },
      })
      .select("_id ownerId")
      .lean();

    if (ownedByOtherTenant) {
      throw ConflictException({
        message:
          "This WhatsApp Business phone number is already connected to another pharmacy account",
      });
    }

    // 5. Subscribe app to tenant's WABA webhooks (best-effort if wabaId present)
    let webhookSubscribed = false;
    if (resolvedWabaId) {
      try {
        webhookSubscribed = await subscribeAppToWaba({
          wabaId: resolvedWabaId,
          accessToken: tokenRes.accessToken,
          apiVersion,
          fetchImpl,
        });
      } catch {
        webhookSubscribed = false;
      }
    }

    // 6. Encrypt token at rest with AES-256-GCM (never store plaintext)
    const encryptedAccessToken = encryptWhatsappToken(tokenRes.accessToken);
    if (!encryptedAccessToken) {
      throw BadRequestException({
        message: "Failed to encrypt WhatsApp credentials",
      });
    }

    const existingForTenant = await integrationModel
      .findOne({ ownerId: user.ownerId })
      .select("_id connectionStatus connectedAt")
      .lean();
    const isReconnect = Boolean(existingForTenant?.connectedAt);
    const now = new Date();

    const updated = await integrationModel
      .findOneAndUpdate(
        { ownerId: user.ownerId },
        {
          $set: {
            provider: "meta",
            wabaId: resolvedWabaId || null,
            phoneNumberId: resolvedPhoneId,
            displayPhoneNumber: phoneMeta.display_phone_number || "",
            verifiedName: phoneMeta.verified_name || "",
            qualityRating: phoneMeta.quality_rating || "",
            encryptedAccessToken,
            tokenExpiresAt: tokenRes.tokenExpiresAt,
            connectionStatus: WhatsappConnectionStatusEnum.CONNECTED,
            connectedAt: now,
            disconnectedAt: null,
            lastVerifiedAt: now,
            webhookSubscribed,
            lastError: "",
            lastErrorCode: "",
            lastErrorAt: null,
            connectedBy: user._id,
          },
        },
        { upsert: true, new: true },
      )
      .lean();

    await auditFn({
      userId: user._id,
      ownerId: user.ownerId,
      action: isReconnect
        ? ActivityActionEnum.WHATSAPP_RECONNECTED
        : ActivityActionEnum.WHATSAPP_CONNECTED,
      entityType: "whatsapp_integration",
      entityId: updated._id,
      newValues: {
        wabaId: updated.wabaId,
        phoneNumberId: updated.phoneNumberId,
        displayPhoneNumber: updated.displayPhoneNumber,
        verifiedName: updated.verifiedName,
        webhookSubscribed: updated.webhookSubscribed,
      },
      ip,
    });

    return serializeWhatsappIntegration(updated);
  } catch (err) {
    const safeMsg = String(err?.message || "Embedded Signup failed").slice(0, 400);
    const isMetaErr = err instanceof MetaWhatsAppApiError;
    const errCode = isMetaErr
      ? err.metaSubcode
        ? `${err.metaCode ?? err.errorCode}:${err.metaSubcode}`
        : String(err.metaCode ?? err.errorCode)
      : "EMBEDDED_SIGNUP_FAILED";

    if (isMetaErr && process.env.NODE_ENV !== "test") {
      // Structured non-secret diagnostics (NEVER log code, appSecret, or accessToken)
      console.warn(
        JSON.stringify({
          level: "warn",
          event: "whatsapp_embedded_signup_meta_error",
          tenantId: String(user.ownerId),
          apiVersion,
          hasRedirectUri: Boolean(validatedRedirectUri),
          errorCode: err.errorCode,
          metaCode: err.metaCode,
          metaSubcode: err.metaSubcode,
          fbtraceId: err.fbtraceId,
          message: safeMsg,
          timestamp: new Date().toISOString(),
        }),
      );
    }

    await integrationModel
      .findOneAndUpdate(
        { ownerId: user.ownerId },
        {
          $set: {
            lastError: safeMsg,
            lastErrorCode: errCode,
            lastErrorAt: new Date(),
          },
        },
        { upsert: true },
      )
      .catch(() => {});

    await auditFn({
      userId: user._id,
      ownerId: user.ownerId,
      action: ActivityActionEnum.WHATSAPP_CONNECTION_FAILED,
      entityType: "whatsapp_integration",
      newValues: {
        errorCode: errCode,
        errorMessage: safeMsg,
        ...(isMetaErr && err.fbtraceId ? { fbtraceId: err.fbtraceId } : {}),
      },
      ip,
    }).catch(() => {});

    throw err;
  }
};

export const getTenantWhatsappConnection = async (
  ownerId,
  deps = {},
) => {
  const integrationModel = deps.integrationModel ?? WhatsappIntegrationModel;
  const messageLogModel = deps.messageLogModel ?? WhatsappMessageLogModel;

  const [doc, statsAgg] = await Promise.all([
    integrationModel.findOne({ ownerId }).lean(),
    messageLogModel
      .aggregate([
        {
          $match: {
            ownerId,
            channel: "tenant",
            direction: "outbound",
          },
        },
        {
          $group: {
            _id: "$status",
            count: { $sum: 1 },
          },
        },
      ])
      .catch(() => []),
  ]);

  const deliveryStats = { sent: 0, delivered: 0, read: 0, failed: 0, total: 0 };
  for (const row of statsAgg ?? []) {
    if (row._id in deliveryStats) {
      deliveryStats[row._id] = row.count;
    }
    deliveryStats.total += row.count;
  }

  return {
    integration: serializeWhatsappIntegration(doc),
    embeddedSignup: getEmbeddedSignupPublicConfig(),
    deliveryStats,
  };
};

export const verifyTenantWhatsappConnection = async (
  user,
  deps = {},
) => {
  const integrationModel = deps.integrationModel ?? WhatsappIntegrationModel;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;

  const doc = await integrationModel
    .findOne({ ownerId: user.ownerId })
    .select("+encryptedAccessToken");

  if (!doc || !doc.phoneNumberId || !doc.encryptedAccessToken) {
    throw BadRequestException({
      message: "WHATSAPP_NOT_CONNECTED: Connect your WhatsApp Business account first",
    });
  }

  const accessToken = decryptWhatsappToken(doc.encryptedAccessToken);
  if (!accessToken) {
    doc.connectionStatus = WhatsappConnectionStatusEnum.ERROR;
    doc.lastError = "Stored credentials could not be decrypted";
    doc.lastErrorAt = new Date();
    await doc.save();
    return serializeWhatsappIntegration(doc.toObject());
  }

  try {
    const details = await fetchPhoneNumberDetails({
      phoneNumberId: doc.phoneNumberId,
      accessToken,
      fetchImpl,
    });
    doc.displayPhoneNumber =
      details.display_phone_number || doc.displayPhoneNumber;
    doc.verifiedName = details.verified_name || doc.verifiedName;
    doc.qualityRating = details.quality_rating || doc.qualityRating;
    doc.connectionStatus = WhatsappConnectionStatusEnum.CONNECTED;
    doc.lastVerifiedAt = new Date();
    doc.lastError = "";
    doc.lastErrorCode = "";
    await doc.save();
    return serializeWhatsappIntegration(doc.toObject());
  } catch (err) {
    const isExpired = err instanceof MetaWhatsAppApiError && err.isTokenExpired;
    doc.connectionStatus = isExpired
      ? WhatsappConnectionStatusEnum.TOKEN_EXPIRED
      : WhatsappConnectionStatusEnum.ERROR;
    doc.lastError = String(err?.message || "Verification failed").slice(0, 400);
    doc.lastErrorCode = isExpired ? "WHATSAPP_TOKEN_EXPIRED" : "VERIFY_FAILED";
    doc.lastErrorAt = new Date();
    await doc.save();
    return serializeWhatsappIntegration(doc.toObject());
  }
};

export const disconnectTenantWhatsapp = async (
  user,
  ip = null,
  deps = {},
) => {
  if (!user?.ownerId || user.role !== RoleEnum.OWNER) {
    throw ForbiddenException({
      message: "Only the Pharmacy Owner can disconnect WhatsApp Business",
    });
  }

  const integrationModel = deps.integrationModel ?? WhatsappIntegrationModel;
  const auditFn = deps.logActivity ?? logActivity;

  const existing = await integrationModel.findOne({ ownerId: user.ownerId });
  if (!existing) {
    return serializeWhatsappIntegration(null);
  }

  const oldPhone = existing.displayPhoneNumber;
  const oldPhoneId = existing.phoneNumberId;

  existing.connectionStatus = WhatsappConnectionStatusEnum.DISCONNECTED;
  existing.encryptedAccessToken = null;
  existing.tokenExpiresAt = null;
  existing.phoneNumberId = null;
  existing.webhookSubscribed = false;
  existing.disconnectedAt = new Date();
  existing.disconnectedBy = user._id;
  existing.lastError = "";
  existing.lastErrorCode = "";
  await existing.save();

  await auditFn({
    userId: user._id,
    ownerId: user.ownerId,
    action: ActivityActionEnum.WHATSAPP_DISCONNECTED,
    entityType: "whatsapp_integration",
    entityId: existing._id,
    oldValues: {
      phoneNumberId: oldPhoneId,
      displayPhoneNumber: oldPhone,
    },
    ip,
  });

  return serializeWhatsappIntegration(existing.toObject());
};

export const updateTenantTemplates = async (templates, user, ip = null) => {
  const updated = await WhatsappIntegrationModel.findOneAndUpdate(
    { ownerId: user.ownerId },
    { $set: { templates } },
    { upsert: true, new: true },
  ).lean();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    action: ActivityActionEnum.WHATSAPP_TEMPLATES_UPDATED,
    entityType: "whatsapp_integration",
    entityId: updated._id,
    newValues: { templateCount: templates.length },
    ip,
  });

  return serializeWhatsappIntegration(updated);
};

export const listMetaApprovedTemplatesForTenant = async (user, deps = {}) => {
  const integrationModel = deps.integrationModel ?? WhatsappIntegrationModel;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;

  const doc = await integrationModel
    .findOne({ ownerId: user.ownerId })
    .select("+encryptedAccessToken")
    .lean();

  if (
    !doc ||
    doc.connectionStatus !== WhatsappConnectionStatusEnum.CONNECTED ||
    !doc.wabaId ||
    !doc.encryptedAccessToken
  ) {
    throw BadRequestException({
      message: "WHATSAPP_NOT_CONNECTED: Connect your WhatsApp Business Account first",
    });
  }

  const accessToken = decryptWhatsappToken(doc.encryptedAccessToken);
  if (!accessToken) {
    throw BadRequestException({ message: "Unable to decrypt WhatsApp credentials" });
  }

  const templates = await fetchWabaTemplates({
    wabaId: doc.wabaId,
    accessToken,
    fetchImpl,
  });

  return templates.map((t) => ({
    name: t.name,
    language: t.language,
    category: t.category,
    status: t.status,
  }));
};

export const listTenantWhatsappMessages = async (ownerId, query) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "status"],
    defaultSort: "createdAt:desc",
    maxLimit: 50,
  });

  const filter = { ownerId, channel: "tenant" };
  if (query.status) filter.status = query.status;
  if (query.direction) filter.direction = query.direction;
  if (query.eventType) filter.eventType = query.eventType;

  const [rows, total] = await Promise.all([
    WhatsappMessageLogModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .lean(),
    WhatsappMessageLogModel.countDocuments(filter),
  ]);

  return {
    count: rows.length,
    data: rows.map((r) => ({
      _id: String(r._id),
      direction: r.direction,
      phoneNumberId: r.phoneNumberId,
      metaMessageId: r.metaMessageId,
      recipientPhone: r.recipientPhone,
      eventType: r.eventType,
      messageType: r.messageType,
      templateName: r.templateName,
      languageCode: r.languageCode,
      bodyPreview: r.bodyPreview,
      status: r.status,
      errorCode: r.errorCode,
      errorMessage: r.errorMessage,
      createdAt: r.createdAt,
    })),
    meta: buildMeta({ ...p, total }),
  };
};

/**
 * Super Admin read-only multi-tenant WhatsApp Integrations Overview.
 * NEVER exposes raw access tokens and NEVER allows sending messages via a tenant's number.
 */
export const getAdminWhatsappOverview = async (query = {}) => {
  const p = parsePagination(query, {
    sortable: ["updatedAt", "connectedAt", "connectionStatus"],
    defaultSort: "updatedAt:desc",
    maxLimit: 50,
  });

  const filter = {};
  if (query.status) {
    filter.connectionStatus = query.status;
  }

  const [
    totalOwners,
    statusCountsAgg,
    messageCountsAgg,
    integrations,
    filteredTotal,
  ] = await Promise.all([
    UserModel.countDocuments({ role: RoleEnum.OWNER }),
    WhatsappIntegrationModel.aggregate([
      { $group: { _id: "$connectionStatus", count: { $sum: 1 } } },
    ]),
    WhatsappMessageLogModel.aggregate([
      { $match: { channel: "tenant", direction: "outbound" } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    WhatsappIntegrationModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("ownerId", "fullName email phone status")
      .lean(),
    WhatsappIntegrationModel.countDocuments(filter),
  ]);

  const statusCounts = {
    connected: 0,
    disconnected: 0,
    token_expired: 0,
    error: 0,
    pending: 0,
  };
  let trackedTenants = 0;
  for (const row of statusCountsAgg) {
    if (row._id in statusCounts) statusCounts[row._id] = row.count;
    trackedTenants += row.count;
  }
  const neverConnected = Math.max(0, totalOwners - trackedTenants);

  const ownerIds = integrations
    .map((i) => i.ownerId?._id ?? i.ownerId)
    .filter(Boolean);

  const [tenantSettings, perTenantMsgAgg] = await Promise.all([
    ownerIds.length
      ? SettingModel.find({ scope: "tenant", ownerId: { $in: ownerIds } })
          .select("ownerId businessName")
          .lean()
      : [],
    ownerIds.length
      ? WhatsappMessageLogModel.aggregate([
          {
            $match: {
              ownerId: { $in: ownerIds },
              channel: "tenant",
              direction: "outbound",
            },
          },
          {
            $group: {
              _id: { ownerId: "$ownerId", status: "$status" },
              count: { $sum: 1 },
            },
          },
        ])
      : [],
  ]);

  const bizMap = new Map(
    tenantSettings.map((s) => [String(s.ownerId), s.businessName || ""]),
  );
  const perTenantStats = new Map();
  for (const row of perTenantMsgAgg) {
    const oid = String(row._id.ownerId);
    const cur = perTenantStats.get(oid) ?? {
      sent: 0,
      delivered: 0,
      read: 0,
      failed: 0,
      total: 0,
    };
    if (row._id.status in cur) cur[row._id.status] = row.count;
    cur.total += row.count;
    perTenantStats.set(oid, cur);
  }

  const platformMessageStats = {
    sent: 0,
    delivered: 0,
    read: 0,
    failed: 0,
    total: 0,
  };
  for (const row of messageCountsAgg) {
    if (row._id in platformMessageStats) {
      platformMessageStats[row._id] = row.count;
    }
    platformMessageStats.total += row.count;
  }

  return {
    summary: {
      totalOwners,
      connectedPharmacies: statusCounts.connected,
      disconnectedPharmacies: statusCounts.disconnected + neverConnected,
      failedIntegrations: statusCounts.error + statusCounts.token_expired,
      expiredTokens: statusCounts.token_expired,
      messageStats: platformMessageStats,
      embeddedSignupConfigured: getEmbeddedSignupPublicConfig().configured,
    },
    items: integrations.map((doc) => {
      const ownerObj =
        doc.ownerId && typeof doc.ownerId === "object" ? doc.ownerId : null;
      const oid = ownerObj ? String(ownerObj._id) : String(doc.ownerId ?? "");
      return {
        ...serializeWhatsappIntegration(doc),
        ownerName: ownerObj?.fullName || "",
        ownerEmail: ownerObj?.email || "",
        pharmacyName: bizMap.get(oid) || ownerObj?.fullName || "",
        deliveryStats: perTenantStats.get(oid) ?? {
          sent: 0,
          delivered: 0,
          read: 0,
          failed: 0,
          total: 0,
        },
      };
    }),
    meta: buildMeta({ ...p, total: filteredTotal }),
  };
};
