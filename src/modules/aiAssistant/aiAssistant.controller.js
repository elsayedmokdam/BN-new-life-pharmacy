import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import {
  generateRateLimiter,
  successResponse,
} from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  requirePermission,
  subscriptionGuardMiddleware as subscriptionGuard,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import { idSchema } from "../../schema/common/common.schema.js";
import {
  aiAssistantChatSchema,
  listAiConversationsSchema,
} from "../../schema/aiAssistant/aiAssistant.schema.js";
import {
  deleteConversation,
  getAssistantStatus,
  getConversationById,
  listConversations,
  sendChatMessage,
} from "./aiAssistant.service.js";

const router = Router();

// Dedicated per-minute rate limit on chat completions to prevent runaway AI cost
const chatLimiter = generateRateLimiter({ ttl: 1, limit: 20 });

/**
 * AI Pharmacy Assistant (Account-Aware Read-Only Chatbot).
 *
 * Layered security enforced on every route:
 * 1. Authentication (live session + user + assigned branches + geofence where enabled)
 * 2. Role check: Pharmacy Owner, Branch Admin, or Staff (Super Admin blocked 403)
 * 3. Layer 1 Subscription Entitlement: `aiPharmacyAssistant` must be enabled in plan
 * 4. Layer 2 Employee Permission: `canUseAiAssistant` (Owner always allowed)
 */
router.use(
  authentication(),
  authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF),
  subscriptionGuard({ feature: "aiPharmacyAssistant", write: false }),
  requirePermission("canUseAiAssistant"),
);

router.get("/status", async (req, res) =>
  successResponse({
    res,
    data: await getAssistantStatus(req.user),
  }),
);

router.get(
  "/conversations",
  validation(listAiConversationsSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listConversations(req.validated.query, req.user),
    }),
);

router.get("/conversations/:id", validation(idSchema), async (req, res) =>
  successResponse({
    res,
    data: await getConversationById(req.validated.params.id, req.user),
  }),
);

router.delete("/conversations/:id", validation(idSchema), async (req, res) =>
  successResponse({
    res,
    message: "Conversation deleted",
    data: await deleteConversation(req.validated.params.id, req.user, req.ip),
  }),
);

router.post(
  "/chat",
  chatLimiter,
  validation(aiAssistantChatSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await sendChatMessage(req.validated.body, req.user, req.ip, {
        requestId: req.requestId,
      }),
    }),
);

export default router;
