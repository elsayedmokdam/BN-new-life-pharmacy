/**
 * Multi-Tenant WhatsApp Cloud API Messaging Service.
 *
 * Strict Multi-Tenant Rules:
 * - Tenant messages (`mode: "tenant"`, default) ALWAYS resolve credentials from the
 *   owning tenant's `WhatsappIntegrationModel` (`ownerId === tenantId`).
 * - NEVER silently falls back to global platform credentials when a tenant is disconnected.
 *   Throws structured error `WHATSAPP_NOT_CONNECTED` instead.
 * - Platform-level messages (`mode: "platform"`) explicitly use global `.env` credentials
 *   for platform-to-owner system alerts (e.g. subscription reminders).
 * - Enforces Meta messaging policies (24h customer service window vs approved templates,
 *   customer opt-out handling) and logs delivery records in `WhatsappMessageLogModel`.
 */
import {
  isWhatsappEnabled,
  NODE_ENV,
  WHATSAPP_API_TOKEN,
  WHATSAPP_API_VERSION,
  WHATSAPP_PHONE_NUMBER_ID,
  WHATSAPP_PROVIDER,
} from "../../config.js";
import {
  WhatsappConnectionStatusEnum,
  WhatsappEventTypeEnum,
  WhatsappMessageStatusEnum,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ConflictException,
} from "../../common/exceptions/index.js";
import { decryptWhatsappToken } from "../../common/security/encryption.security.js";
import {
  CustomerModel,
  WhatsappIntegrationModel,
  WhatsappMessageLogModel,
} from "../../DB/models/index.js";
import {
  MetaWhatsAppApiError,
  normalizeWhatsAppRecipientPhone,
  sendMetaCloudApiMessage,
} from "./whatsapp.metaClient.js";

const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

export const whatsappOutbox = [];

export class WhatsAppMessagingError extends Error {
  constructor(code, message, status = 400, meta = {}) {
    super(message);
    this.name = "WhatsAppMessagingError";
    this.code = code;
    this.status = status;
    this.meta = meta;
    this.cause = { status, code, ...meta };
  }
}

export const isWithinCustomerServiceWindow = (lastInboundAt, now = new Date()) => {
  if (!lastInboundAt) return false;
  const diff = new Date(now).getTime() - new Date(lastInboundAt).getTime();
  return diff >= 0 && diff <= SERVICE_WINDOW_MS;
};

const resolveTenantTemplateConfig = (integration, eventType) => {
  if (!integration?.templates?.length || !eventType) return null;
  return (
    integration.templates.find(
      (tpl) => tpl.eventType === eventType && tpl.enabled !== false && tpl.templateName,
    ) ?? null
  );
};

/**
 * Resolves and validates a tenant's active WhatsApp Cloud API credentials.
 * Never returns plaintext tokens outside this server-side sending pipeline.
 */
export const resolveTenantWhatsappCredentials = async (
  tenantId,
  { integrationModel = WhatsappIntegrationModel } = {},
) => {
  if (!tenantId) {
    throw new WhatsAppMessagingError(
      "WHATSAPP_TENANT_REQUIRED",
      "Tenant identity is required to send pharmacy WhatsApp messages",
      400,
    );
  }

  const query = integrationModel.findOne({ ownerId: tenantId });
  const integration =
    typeof query?.select === "function"
      ? await query.select("+encryptedAccessToken").lean()
      : await query;

  if (
    !integration ||
    integration.connectionStatus === WhatsappConnectionStatusEnum.DISCONNECTED ||
    !integration.phoneNumberId ||
    !integration.encryptedAccessToken
  ) {
    throw new WhatsAppMessagingError(
      "WHATSAPP_NOT_CONNECTED",
      "This pharmacy has not connected a WhatsApp Business account yet",
      400,
    );
  }

  if (integration.connectionStatus === WhatsappConnectionStatusEnum.TOKEN_EXPIRED) {
    throw new WhatsAppMessagingError(
      "WHATSAPP_TOKEN_EXPIRED",
      "WhatsApp Business access token has expired. Please reconnect your WhatsApp account.",
      401,
    );
  }

  if (integration.connectionStatus !== WhatsappConnectionStatusEnum.CONNECTED) {
    throw new WhatsAppMessagingError(
      "WHATSAPP_NOT_CONNECTED",
      "WhatsApp Business connection is not active. Please reconnect your account.",
      400,
    );
  }

  if (
    integration.tokenExpiresAt &&
    new Date(integration.tokenExpiresAt).getTime() <= Date.now()
  ) {
    await integrationModel
      .updateOne(
        { _id: integration._id },
        {
          $set: {
            connectionStatus: WhatsappConnectionStatusEnum.TOKEN_EXPIRED,
            lastError: "Access token expired",
            lastErrorCode: "WHATSAPP_TOKEN_EXPIRED",
            lastErrorAt: new Date(),
          },
        },
      )
      .catch(() => {});
    throw new WhatsAppMessagingError(
      "WHATSAPP_TOKEN_EXPIRED",
      "WhatsApp Business access token has expired. Please reconnect your WhatsApp account.",
      401,
    );
  }

  let accessToken = null;
  try {
    accessToken = decryptWhatsappToken(integration.encryptedAccessToken);
  } catch {
    accessToken = null;
  }

  if (!accessToken) {
    throw new WhatsAppMessagingError(
      "WHATSAPP_CREDENTIALS_INVALID",
      "Stored WhatsApp credentials could not be decrypted. Please reconnect your account.",
      500,
    );
  }

  return {
    integration,
    phoneNumberId: integration.phoneNumberId,
    accessToken,
  };
};

/**
 * Tenant-aware WhatsApp message dispatch.
 *
 * Accepts either modern signature (`tenantId`, `recipientPhone`, `message`)
 * or legacy fields (`toPhone`, `bodyText`) for backward compatibility.
 */
export const sendWhatsAppMessage = async (
  {
    tenantId = null,
    recipientPhone,
    toPhone,
    message,
    bodyText,
    messageType = null, // "template" | "text" | null (auto-resolved by policy)
    templateName = "",
    languageCode = "ar",
    templateComponents = [],
    eventType = WhatsappEventTypeEnum.CUSTOMER_NOTIFICATION,
    customerId = null,
    entityType = "",
    entityId = null,
    idempotencyKey = null,
    mode = "tenant", // "tenant" (default, strict) | "platform" (explicit platform-only)
    allowFreeFormOutsideWindow = false,
  },
  deps = {},
) => {
  // TEMPORARILY DISABLED pending Meta Business Verification and business documents.
  // Short-circuit cleanly before any credential lookup, quota write, or Meta API request.
  if (!isWhatsappEnabled()) {
    return {
      delivered: false,
      skipped: true,
      disabled: true,
      reason: "WHATSAPP_TEMPORARILY_DISABLED",
      channel: mode,
    };
  }

  const integrationModel = deps.integrationModel ?? WhatsappIntegrationModel;
  const messageLogModel = deps.messageLogModel ?? WhatsappMessageLogModel;
  const customerModel = deps.customerModel ?? CustomerModel;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const useTestOutbox =
    deps.useTestOutbox ?? (NODE_ENV === "test" && !deps.fetchImpl);

  const normalizedPhone = normalizeWhatsAppRecipientPhone(
    recipientPhone ?? toPhone,
  );
  if (!normalizedPhone) {
    throw new WhatsAppMessagingError(
      "WHATSAPP_INVALID_RECIPIENT",
      "Invalid WhatsApp recipient phone number",
      400,
    );
  }

  const resolvedText = String(message ?? bodyText ?? "").trim();

  // Idempotency guard (prevents duplicate customer notifications on retries)
  if (idempotencyKey && tenantId && messageLogModel) {
    const existingLog = await messageLogModel
      .findOne({ ownerId: tenantId, idempotencyKey })
      .lean();
    if (existingLog) {
      return {
        delivered: existingLog.status !== WhatsappMessageStatusEnum.FAILED,
        duplicate: true,
        provider: "meta-cloud-api",
        channel: existingLog.channel,
        tenantId: String(tenantId),
        phoneNumberId: existingLog.phoneNumberId,
        messageId: existingLog.metaMessageId,
        status: existingLog.status,
      };
    }
  }

  // ── Explicit Platform-Level Channel (NEVER used silently for tenant sends) ─
  if (mode === "platform") {
    if (useTestOutbox) {
      const entry = {
        channel: "platform",
        tenantId: tenantId ? String(tenantId) : null,
        phoneNumberId: WHATSAPP_PHONE_NUMBER_ID || "platform_test_number",
        recipientPhone: normalizedPhone,
        toPhone: normalizedPhone,
        messageType: templateName ? "template" : "text",
        templateName,
        bodyText: resolvedText,
        languageCode,
        eventType,
        sentAt: new Date().toISOString(),
      };
      whatsappOutbox.push(entry);
      return { delivered: true, provider: "test-outbox", ...entry };
    }

    if (
      WHATSAPP_PROVIDER !== "meta" ||
      !WHATSAPP_API_TOKEN ||
      !WHATSAPP_PHONE_NUMBER_ID
    ) {
      return {
        delivered: false,
        skipped: true,
        reason: "PLATFORM_WHATSAPP_NOT_CONFIGURED",
        channel: "platform",
      };
    }

    const sendRes = await sendMetaCloudApiMessage({
      phoneNumberId: WHATSAPP_PHONE_NUMBER_ID,
      accessToken: WHATSAPP_API_TOKEN,
      recipientPhone: normalizedPhone,
      messageType: templateName ? "template" : "text",
      bodyText: resolvedText,
      templateName,
      languageCode,
      templateComponents,
      apiVersion: WHATSAPP_API_VERSION,
      fetchImpl,
    });

    if (messageLogModel) {
      await messageLogModel
        .create({
          ownerId: tenantId ?? null,
          channel: "platform",
          direction: "outbound",
          phoneNumberId: WHATSAPP_PHONE_NUMBER_ID,
          metaMessageId: sendRes.messageId,
          recipientPhone: normalizedPhone,
          eventType,
          messageType: templateName ? "template" : "text",
          templateName,
          languageCode,
          bodyPreview: resolvedText.slice(0, 500),
          status: WhatsappMessageStatusEnum.SENT,
          statusHistory: [{ status: WhatsappMessageStatusEnum.SENT }],
          idempotencyKey,
          entityType,
          entityId,
        })
        .catch(() => {});
    }

    return {
      delivered: true,
      provider: "meta-cloud-api",
      channel: "platform",
      phoneNumberId: WHATSAPP_PHONE_NUMBER_ID,
      messageId: sendRes.messageId,
      status: WhatsappMessageStatusEnum.SENT,
    };
  }

  // ── Tenant-Scoped Channel (Strictly uses tenant's own connected account) ──
  const { integration, phoneNumberId, accessToken } =
    await resolveTenantWhatsappCredentials(tenantId, { integrationModel });

  // Customer consent & 24h Meta Customer Service Window check
  let customerDoc = null;
  if (customerId && customerModel) {
    customerDoc = await customerModel
      .findOne({ _id: customerId, ownerId: tenantId })
      .select("whatsappOptIn whatsappOptOut lastWhatsappInboundAt")
      .lean();
  }

  if (customerDoc?.whatsappOptOut) {
    return {
      delivered: false,
      skipped: true,
      reason: "WHATSAPP_CUSTOMER_OPTED_OUT",
      channel: "tenant",
      tenantId: String(tenantId),
      phoneNumberId,
    };
  }

  const inServiceWindow = isWithinCustomerServiceWindow(
    customerDoc?.lastWhatsappInboundAt,
  );
  const configuredTpl = resolveTenantTemplateConfig(integration, eventType);
  const resolvedTemplateName = templateName || configuredTpl?.templateName || "";
  const resolvedLang = configuredTpl?.languageCode || languageCode || "ar";

  let finalMessageType = messageType;
  if (!finalMessageType) {
    if (resolvedTemplateName && (!inServiceWindow || !resolvedText)) {
      finalMessageType = "template";
    } else if (resolvedText) {
      finalMessageType = "text";
    } else if (resolvedTemplateName) {
      finalMessageType = "template";
    } else {
      throw new WhatsAppMessagingError(
        "WHATSAPP_EMPTY_MESSAGE",
        "Either a message body or an approved template name is required",
        400,
      );
    }
  }

  // Enforce Meta policy: customer-facing messages outside 24h window require an approved template
  const isCustomerMessage = Boolean(customerId);
  if (
    isCustomerMessage &&
    finalMessageType === "text" &&
    !inServiceWindow &&
    !allowFreeFormOutsideWindow
  ) {
    if (resolvedTemplateName) {
      finalMessageType = "template";
    } else {
      throw new WhatsAppMessagingError(
        "WHATSAPP_TEMPLATE_REQUIRED_OUTSIDE_WINDOW",
        "Customer is outside the 24-hour WhatsApp service window. Configure an approved template for this event.",
        400,
      );
    }
  }

  if (finalMessageType === "template" && !resolvedTemplateName) {
    throw new WhatsAppMessagingError(
      "WHATSAPP_TEMPLATE_REQUIRED",
      "An approved WhatsApp template name is required",
      400,
    );
  }

  if (useTestOutbox) {
    const mockMsgId = `wamid.test.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
    const entry = {
      channel: "tenant",
      tenantId: String(tenantId),
      phoneNumberId,
      recipientPhone: normalizedPhone,
      toPhone: normalizedPhone,
      messageType: finalMessageType,
      templateName: resolvedTemplateName,
      bodyText: resolvedText,
      languageCode: resolvedLang,
      eventType,
      messageId: mockMsgId,
      sentAt: new Date().toISOString(),
    };
    whatsappOutbox.push(entry);
    if (messageLogModel) {
      await messageLogModel
        .create({
          ownerId: tenantId,
          channel: "tenant",
          direction: "outbound",
          phoneNumberId,
          metaMessageId: mockMsgId,
          recipientPhone: normalizedPhone,
          customerId,
          eventType,
          messageType: finalMessageType,
          templateName: resolvedTemplateName,
          languageCode: resolvedLang,
          bodyPreview: resolvedText.slice(0, 500),
          status: WhatsappMessageStatusEnum.SENT,
          statusHistory: [{ status: WhatsappMessageStatusEnum.SENT }],
          idempotencyKey,
          entityType,
          entityId,
        })
        .catch(() => {});
    }
    return {
      delivered: true,
      provider: "test-outbox",
      status: WhatsappMessageStatusEnum.SENT,
      ...entry,
    };
  }

  try {
    const sendRes = await sendMetaCloudApiMessage({
      phoneNumberId,
      accessToken,
      recipientPhone: normalizedPhone,
      messageType: finalMessageType,
      bodyText: resolvedText,
      templateName: resolvedTemplateName,
      languageCode: resolvedLang,
      templateComponents,
      apiVersion: WHATSAPP_API_VERSION,
      fetchImpl,
    });

    if (messageLogModel) {
      await messageLogModel
        .create({
          ownerId: tenantId,
          channel: "tenant",
          direction: "outbound",
          phoneNumberId,
          metaMessageId: sendRes.messageId,
          recipientPhone: normalizedPhone,
          customerId,
          eventType,
          messageType: finalMessageType,
          templateName: resolvedTemplateName,
          languageCode: resolvedLang,
          bodyPreview: resolvedText.slice(0, 500),
          status: WhatsappMessageStatusEnum.SENT,
          statusHistory: [{ status: WhatsappMessageStatusEnum.SENT }],
          idempotencyKey,
          entityType,
          entityId,
        })
        .catch(() => {});
    }

    return {
      delivered: true,
      provider: "meta-cloud-api",
      channel: "tenant",
      tenantId: String(tenantId),
      phoneNumberId,
      messageId: sendRes.messageId,
      messageType: finalMessageType,
      templateName: resolvedTemplateName,
      status: WhatsappMessageStatusEnum.SENT,
    };
  } catch (err) {
    const isMetaErr = err instanceof MetaWhatsAppApiError;
    const isExpired = Boolean(isMetaErr && err.isTokenExpired);
    const errorCode = isExpired
      ? "WHATSAPP_TOKEN_EXPIRED"
      : isMetaErr
        ? String(err.metaCode ?? err.errorCode)
        : "WHATSAPP_SEND_FAILED";
    const safeErrorMessage = String(err?.message || "Meta WhatsApp API send failed").slice(
      0,
      400,
    );

    if (isExpired && integrationModel) {
      await integrationModel
        .updateOne(
          { _id: integration._id },
          {
            $set: {
              connectionStatus: WhatsappConnectionStatusEnum.TOKEN_EXPIRED,
              lastError: safeErrorMessage,
              lastErrorCode: "WHATSAPP_TOKEN_EXPIRED",
              lastErrorAt: new Date(),
            },
          },
        )
        .catch(() => {});
    } else if (integrationModel) {
      await integrationModel
        .updateOne(
          { _id: integration._id },
          {
            $set: {
              lastError: safeErrorMessage,
              lastErrorCode: errorCode,
              lastErrorAt: new Date(),
            },
          },
        )
        .catch(() => {});
    }

    if (messageLogModel) {
      await messageLogModel
        .create({
          ownerId: tenantId,
          channel: "tenant",
          direction: "outbound",
          phoneNumberId,
          recipientPhone: normalizedPhone,
          customerId,
          eventType,
          messageType: finalMessageType,
          templateName: resolvedTemplateName,
          languageCode: resolvedLang,
          bodyPreview: resolvedText.slice(0, 500),
          status: WhatsappMessageStatusEnum.FAILED,
          statusHistory: [
            {
              status: WhatsappMessageStatusEnum.FAILED,
              errorCode,
              errorMessage: safeErrorMessage,
            },
          ],
          errorCode,
          errorMessage: safeErrorMessage,
          idempotencyKey,
          entityType,
          entityId,
        })
        .catch(() => {});
    }

    throw new WhatsAppMessagingError(
      errorCode,
      safeErrorMessage,
      isExpired ? 401 : 502,
      { metaCode: isMetaErr ? err.metaCode : null },
    );
  }
};

export { BadRequestException, ConflictException };
