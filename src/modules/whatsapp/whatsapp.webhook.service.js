/**
 * Official Meta WhatsApp Cloud API Webhook Verification & Event Processor.
 *
 * Security & Reliability Guarantees:
 * - GET challenge verification uses timing-safe comparison against `WHATSAPP_WEBHOOK_VERIFY_TOKEN`.
 * - POST payload authenticity is verified via HMAC-SHA256 (`X-Hub-Signature-256`) using `WHATSAPP_APP_SECRET`.
 * - Tenant routing ALWAYS resolves via `metadata.phone_number_id` in `WhatsappIntegrationModel`
 *   (never trusts arbitrary tenant fields inside webhook payloads).
 * - Deduplicates every status update, inbound message, and account event via `WhatsappWebhookEventModel`.
 * - Tracks 24-hour customer service window (`CustomerModel.lastWhatsappInboundAt`) and honors
 *   opt-out (`STOP` / `إلغاء` / `إيقاف`) & opt-in (`START` / `اشتراك`) keywords automatically.
 */
import {
  WHATSAPP_APP_SECRET,
  WHATSAPP_WEBHOOK_VERIFY_TOKEN,
} from "../../config.js";
import {
  WhatsappConnectionStatusEnum,
  WhatsappEventTypeEnum,
  WhatsappMessageStatusEnum,
} from "../../common/enum/index.js";
import { ForbiddenException } from "../../common/exceptions/index.js";
import {
  timingSafeStringEqual,
  verifyMetaWebhookSignature,
} from "../../common/security/encryption.security.js";
import {
  CustomerModel,
  WhatsappIntegrationModel,
  WhatsappMessageLogModel,
  WhatsappWebhookEventModel,
} from "../../DB/models/index.js";
import { normalizeWhatsAppRecipientPhone } from "./whatsapp.metaClient.js";

const OPT_OUT_REGEX =
  /^(?:stop|unsubscribe|cancel|optout|opt-out|الغاء|إلغاء|ايقاف|إيقاف|توقف)$/i;
const OPT_IN_REGEX = /^(?:start|subscribe|optin|opt-in|اشتراك|تفعيل|ابدأ|ابدا)$/i;

const VALID_META_STATUSES = new Set([
  WhatsappMessageStatusEnum.SENT,
  WhatsappMessageStatusEnum.DELIVERED,
  WhatsappMessageStatusEnum.READ,
  WhatsappMessageStatusEnum.FAILED,
]);

export const verifyWebhookChallenge = (
  query,
  { verifyToken = WHATSAPP_WEBHOOK_VERIFY_TOKEN } = {},
) => {
  const mode = String(query?.["hub.mode"] ?? "");
  const token = String(query?.["hub.verify_token"] ?? "");
  const challenge = String(query?.["hub.challenge"] ?? "");

  if (
    mode !== "subscribe" ||
    !verifyToken ||
    !challenge ||
    !timingSafeStringEqual(token, verifyToken)
  ) {
    throw ForbiddenException({
      message: "WhatsApp webhook verification failed",
    });
  }
  return challenge;
};

export const assertValidWebhookSignature = ({
  rawBody,
  signatureHeader,
  appSecret = WHATSAPP_APP_SECRET,
}) => {
  const ok = verifyMetaWebhookSignature({
    rawBody,
    signatureHeader,
    appSecret,
  });
  if (!ok) {
    throw ForbiddenException({
      message: "Invalid Meta webhook signature",
    });
  }
  return true;
};

const claimWebhookEventIdempotency = async (
  { eventKey, ownerId, phoneNumberId, eventKind, statusValue = "" },
  eventModel,
) => {
  try {
    await eventModel.create({
      eventKey,
      ownerId: ownerId ?? null,
      phoneNumberId: phoneNumberId ?? null,
      eventKind,
      statusValue,
      processedAt: new Date(),
    });
    return true;
  } catch (err) {
    if (err?.code === 11000 || err?.isDuplicate === true) {
      return false;
    }
    throw err;
  }
};

/**
 * Processes a verified Meta WhatsApp Webhook payload idempotently.
 */
export const processMetaWebhookPayload = async (
  payload,
  deps = {},
) => {
  const integrationModel = deps.integrationModel ?? WhatsappIntegrationModel;
  const messageLogModel = deps.messageLogModel ?? WhatsappMessageLogModel;
  const webhookEventModel = deps.webhookEventModel ?? WhatsappWebhookEventModel;
  const customerModel = deps.customerModel ?? CustomerModel;

  const summary = {
    processed: 0,
    duplicatesSkipped: 0,
    unmatchedPhoneNumbers: 0,
    statusUpdates: 0,
    inboundMessages: 0,
    accountEvents: 0,
  };

  if (!payload || payload.object !== "whatsapp_business_account") {
    return summary;
  }

  const entries = Array.isArray(payload.entry) ? payload.entry : [];
  for (const entry of entries) {
    const wabaId = String(entry?.id ?? "").trim() || null;
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];

    for (const change of changes) {
      const field = change?.field;
      const value = change?.value ?? {};

      if (field === "messages") {
        const phoneNumberId = String(value?.metadata?.phone_number_id ?? "").trim();
        if (!phoneNumberId) continue;

        // Strictly derive tenant ONLY from verified receiving phoneNumberId
        const integration = await integrationModel
          .findOne({ phoneNumberId })
          .select("_id ownerId phoneNumberId")
          .lean();

        if (!integration) {
          summary.unmatchedPhoneNumbers += 1;
          continue;
        }
        const ownerId = integration.ownerId;

        // 1. Outgoing Message Delivery Status Updates (sent / delivered / read / failed)
        const statuses = Array.isArray(value.statuses) ? value.statuses : [];
        for (const st of statuses) {
          const metaMessageId = String(st?.id ?? "").trim();
          const statusVal = String(st?.status ?? "").trim().toLowerCase();
          const ts = String(st?.timestamp ?? "");
          if (!metaMessageId || !VALID_META_STATUSES.has(statusVal)) continue;

          const eventKey = `status:${phoneNumberId}:${metaMessageId}:${statusVal}:${ts}`;
          const claimed = await claimWebhookEventIdempotency(
            {
              eventKey,
              ownerId,
              phoneNumberId,
              eventKind: "status_update",
              statusValue: statusVal,
            },
            webhookEventModel,
          );
          if (!claimed) {
            summary.duplicatesSkipped += 1;
            continue;
          }

          const firstErr = Array.isArray(st.errors) ? st.errors[0] : null;
          const errorCode = firstErr?.code ? String(firstErr.code) : "";
          const errorMessage = firstErr?.title || firstErr?.message || "";
          const eventDate = ts
            ? new Date(Number(ts) * 1000)
            : new Date();

          await messageLogModel.updateOne(
            { ownerId, metaMessageId },
            {
              $set: {
                status: statusVal,
                ...(errorCode ? { errorCode } : {}),
                ...(errorMessage ? { errorMessage: errorMessage.slice(0, 500) } : {}),
              },
              $push: {
                statusHistory: {
                  status: statusVal,
                  timestamp: Number.isNaN(eventDate.getTime())
                    ? new Date()
                    : eventDate,
                  errorCode,
                  errorMessage: errorMessage.slice(0, 500),
                },
              },
            },
          );

          summary.processed += 1;
          summary.statusUpdates += 1;
        }

        // 2. Incoming Customer Messages (opens 24h window + honors opt-out/opt-in)
        const messages = Array.isArray(value.messages) ? value.messages : [];
        for (const msg of messages) {
          const metaMessageId = String(msg?.id ?? "").trim();
          if (!metaMessageId) continue;

          const eventKey = `inbound:${phoneNumberId}:${metaMessageId}`;
          const claimed = await claimWebhookEventIdempotency(
            {
              eventKey,
              ownerId,
              phoneNumberId,
              eventKind: "inbound_message",
              statusValue: "received",
            },
            webhookEventModel,
          );
          if (!claimed) {
            summary.duplicatesSkipped += 1;
            continue;
          }

          const fromPhone = normalizeWhatsAppRecipientPhone(msg.from) || String(msg.from ?? "");
          const textBody = String(msg?.text?.body ?? "").trim();
          const receivedAt = msg.timestamp
            ? new Date(Number(msg.timestamp) * 1000)
            : new Date();

          // Update tenant's customer 24h Customer Service Window & consent flags
          let customerId = null;
          if (fromPhone && customerModel) {
            const localEgPhone = fromPhone.startsWith("201")
              ? fromPhone.slice(1)
              : fromPhone;
            const phoneCandidates = [...new Set([fromPhone, `+${fromPhone}`, localEgPhone])];
            const customer = await customerModel
              .findOne({
                ownerId,
                $or: [
                  { normalizedPhone: { $in: phoneCandidates } },
                  { phone: { $in: phoneCandidates } },
                ],
              })
              .select("_id")
              .lean();

            if (customer) {
              customerId = customer._id;
              const consentPatch = {
                lastWhatsappInboundAt: Number.isNaN(receivedAt.getTime())
                  ? new Date()
                  : receivedAt,
              };
              if (OPT_OUT_REGEX.test(textBody)) {
                consentPatch.whatsappOptOut = true;
                consentPatch.whatsappOptOutAt = new Date();
                consentPatch.whatsappOptIn = false;
              } else if (OPT_IN_REGEX.test(textBody)) {
                consentPatch.whatsappOptIn = true;
                consentPatch.whatsappOptInAt = new Date();
                consentPatch.whatsappOptOut = false;
              }
              await customerModel.updateOne(
                { _id: customer._id, ownerId },
                { $set: consentPatch },
              );
            }
          }

          await messageLogModel.create({
            ownerId,
            channel: "tenant",
            direction: "inbound",
            phoneNumberId,
            metaMessageId,
            recipientPhone: fromPhone,
            customerId,
            eventType: WhatsappEventTypeEnum.INBOUND_MESSAGE,
            messageType: msg.type === "text" ? "text" : "other",
            bodyPreview: textBody.slice(0, 500),
            status: WhatsappMessageStatusEnum.RECEIVED,
            statusHistory: [
              {
                status: WhatsappMessageStatusEnum.RECEIVED,
                timestamp: Number.isNaN(receivedAt.getTime())
                  ? new Date()
                  : receivedAt,
              },
            ],
          });

          summary.processed += 1;
          summary.inboundMessages += 1;
        }
      } else if (
        field === "phone_number_quality_update" ||
        field === "phone_number_name_update" ||
        field === "account_update"
      ) {
        const displayPhone = String(value?.display_phone_number ?? "").trim();
        const eventKey = `acct:${wabaId || "na"}:${field}:${displayPhone || value?.event || "evt"}:${entry?.time || ""}`;
        const claimed = await claimWebhookEventIdempotency(
          {
            eventKey,
            ownerId: null,
            phoneNumberId: null,
            eventKind: "account_event",
            statusValue: String(value?.event || value?.current_limit || field),
          },
          webhookEventModel,
        );
        if (!claimed) {
          summary.duplicatesSkipped += 1;
          continue;
        }

        if (wabaId) {
          const patch = {};
          if (field === "phone_number_quality_update" && value?.current_limit) {
            patch.qualityRating = String(value.current_limit);
          }
          if (field === "phone_number_name_update" && value?.requested_verified_name) {
            if (value.decision === "APPROVED") {
              patch.verifiedName = String(value.requested_verified_name);
            }
          }
          if (field === "account_update" && value?.event === "DISABLED_UPDATE") {
            patch.connectionStatus = WhatsappConnectionStatusEnum.ERROR;
            patch.lastError = "WhatsApp Business Account disabled by Meta";
            patch.lastErrorCode = "META_ACCOUNT_DISABLED";
            patch.lastErrorAt = new Date();
          }
          if (Object.keys(patch).length > 0) {
            await integrationModel.updateMany({ wabaId }, { $set: patch });
          }
        }
        summary.processed += 1;
        summary.accountEvents += 1;
      }
    }
  }

  return summary;
};
