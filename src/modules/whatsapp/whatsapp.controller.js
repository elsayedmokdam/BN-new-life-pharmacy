import { Router } from "express";
import { isWhatsappEnabled } from "../../config.js";
import { RoleEnum } from "../../common/enum/index.js";
import { generateRateLimiter, successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  subscriptionGuardMiddleware as subscriptionGuard,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  adminWhatsappOverviewSchema,
  completeEmbeddedSignupSchema,
  listWhatsappMessagesSchema,
  sendTenantWhatsappTestSchema,
  updateNotificationSettingsSchema,
  updateWhatsappTemplatesSchema,
} from "../../schema/whatsapp/whatsapp.schema.js";
import {
  completeEmbeddedSignup,
  disconnectTenantWhatsapp,
  getAdminWhatsappOverview,
  getTenantWhatsappConnection,
  listMetaApprovedTemplatesForTenant,
  listTenantWhatsappMessages,
  startEmbeddedSignup,
  updateTenantTemplates,
  verifyTenantWhatsappConnection,
} from "./whatsapp.integration.service.js";
import {
  getNotificationSettings,
  sendDeadStockDigest,
  sendTestWhatsApp,
  updateNotificationSettings,
} from "./whatsapp.service.js";
import {
  assertValidWebhookSignature,
  processMetaWebhookPayload,
  verifyWebhookChallenge,
} from "./whatsapp.webhook.service.js";

const router = Router();
const webhookLimiter = generateRateLimiter({ ttl: 1, limit: 600 });
const onboardingLimiter = generateRateLimiter({ ttl: 15, limit: 25 });

/**
 * TEMPORARILY DISABLED pending Meta Business Verification and required business documents.
 * Blocks WhatsApp Cloud API, Embedded Signup, template, message, and test endpoints
 * while preserving `/whatsapp/settings` so Owners can still manage in-app notifications.
 * Reactivate by setting `WHATSAPP_ENABLED=true`.
 */
const requireWhatsappEnabled = (_req, res, next) => {
  if (!isWhatsappEnabled()) {
    return res.status(503).json({
      status: 503,
      code: "WHATSAPP_TEMPORARILY_DISABLED",
      message:
        "WhatsApp integration is temporarily disabled pending Meta Business Verification.",
    });
  }
  return next();
};

// ── Public Meta WhatsApp Webhook Endpoints (Signature / Token Verified) ────
router.get("/webhook", webhookLimiter, (req, res) => {
  if (!isWhatsappEnabled()) {
    return res.status(503).json({
      status: 503,
      code: "WHATSAPP_TEMPORARILY_DISABLED",
      message:
        "WhatsApp webhook endpoint is temporarily disabled pending Meta Business Verification.",
    });
  }
  const challenge = verifyWebhookChallenge(req.query);
  return res.status(200).type("text/plain").send(challenge);
});

router.post("/webhook", webhookLimiter, (req, res) => {
  if (!isWhatsappEnabled()) {
    // Acknowledge cleanly with 200 without processing or triggering Meta retry storms
    return res.status(200).json({
      received: false,
      disabled: true,
      code: "WHATSAPP_TEMPORARILY_DISABLED",
    });
  }

  assertValidWebhookSignature({
    rawBody: req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {})),
    signatureHeader: req.headers["x-hub-signature-256"],
  });

  // Acknowledge Meta immediately (within 20s timeout requirement), process idempotently asynchronously
  res.status(200).json({ received: true });
  setImmediate(() => {
    processMetaWebhookPayload(req.body).catch((err) => {
      console.error("[WhatsApp Webhook] async processing error:", err?.message);
    });
  });
});

// ── Authenticated Routes ───────────────────────────────────────────────────
router.use(authentication());

// ── Super Admin Read-Only Platform Overview (NO token exposure, NO tenant sending)
router.get(
  "/admin/overview",
  requireWhatsappEnabled,
  authorization(RoleEnum.SUPER_ADMIN),
  validation(adminWhatsappOverviewSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getAdminWhatsappOverview(req.validated.query),
    }),
);

// ── Pharmacy Owner Multi-Tenant WhatsApp Management ────────────────────────
router.use(authorization(RoleEnum.OWNER));

// Preserved active so Owners can continue managing In-App Notification preferences
router.get("/settings", async (req, res) =>
  successResponse({
    res,
    data: await getNotificationSettings(req.user.ownerId),
  }),
);

router.patch(
  "/settings",
  validation(updateNotificationSettingsSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Notification & WhatsApp settings updated",
      data: await updateNotificationSettings(
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

// All WhatsApp Cloud API & Embedded Signup endpoints below are gated by WHATSAPP_ENABLED
router.use(requireWhatsappEnabled);

router.get("/connection", async (req, res) =>
  successResponse({
    res,
    data: await getTenantWhatsappConnection(req.user.ownerId),
  }),
);

router.post(
  "/embedded-signup/start",
  onboardingLimiter,
  async (req, res) =>
    successResponse({
      res,
      data: await startEmbeddedSignup(req.user),
    }),
);

router.post(
  "/embedded-signup/complete",
  onboardingLimiter,
  validation(completeEmbeddedSignupSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "WhatsApp Business account connected successfully",
      data: await completeEmbeddedSignup(req.validated.body, req.user, req.ip),
    }),
);

router.post("/connection/verify", onboardingLimiter, async (req, res) =>
  successResponse({
    res,
    message: "WhatsApp Business connection verified",
    data: await verifyTenantWhatsappConnection(req.user),
  }),
);

router.post("/connection/disconnect", onboardingLimiter, async (req, res) =>
  successResponse({
    res,
    message: "WhatsApp Business account disconnected",
    data: await disconnectTenantWhatsapp(req.user, req.ip),
  }),
);

router.put(
  "/templates",
  validation(updateWhatsappTemplatesSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "WhatsApp message templates updated",
      data: await updateTenantTemplates(
        req.validated.body.templates,
        req.user,
        req.ip,
      ),
    }),
);

router.get("/templates/meta", async (req, res) =>
  successResponse({
    res,
    data: await listMetaApprovedTemplatesForTenant(req.user),
  }),
);

router.get(
  "/messages",
  validation(listWhatsappMessagesSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listTenantWhatsappMessages(req.user.ownerId, req.validated.query),
    }),
);

router.post(
  "/test",
  subscriptionGuard({ feature: "whatsapp", write: true }),
  validation(sendTenantWhatsappTestSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Test WhatsApp message dispatched",
      data: await sendTestWhatsApp(req.user, req.validated.body),
    }),
);

router.post(
  "/send-dead-stock-now",
  subscriptionGuard({ feature: "whatsapp", write: true }),
  async (req, res) =>
    successResponse({
      res,
      message: "Dead-stock WhatsApp digest sent",
      data: await sendDeadStockDigest(req.user),
    }),
);

export default router;
