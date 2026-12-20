import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  fileUploadMiddleware,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  createPlanSchema,
  createSubscriptionSchema,
  listCashCollectionsSchema,
  listSubscriptionsSchema,
  renewSubscriptionSchema,
  subscriptionStatusSchema,
  syncPlanFeaturesSchema,
  updatePlanSchema,
} from "../../schema/subscription/subscription.schema.js";
import {
  assignSubscriptionWithCash,
  createPlan,
  getMySubscription,
  getPublicPlanByCode,
  listCashCollections,
  listPlans,
  listPublicPlans,
  listSubscriptions,
  renewSubscription,
  setSubscriptionStatus,
  syncPlanFeaturesToSubscribers,
  updatePlan,
} from "./subscription.service.js";

const router = Router();

// Public pricing catalog endpoints (unauthenticated, strictly sanitized DTOs, active + isPublic plans only)
router.get("/public/plans", async (_req, res) =>
  successResponse({ res, data: await listPublicPlans() }),
);

router.get("/public/plans/:code", async (req, res) =>
  successResponse({ res, data: await getPublicPlanByCode(req.params.code) }),
);

router.use(authentication());

router.get(
  "/plans",
  authorization(RoleEnum.SUPER_ADMIN, RoleEnum.OWNER),
  async (req, res) =>
    successResponse({ res, data: await listPlans(req.query) }),
);

router.post(
  "/plans",
  authorization(RoleEnum.SUPER_ADMIN),
  validation(createPlanSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Subscription plan created",
      data: await createPlan(req.validated.body, req.user, req.ip),
    }),
);

router.patch(
  "/plans/:id",
  authorization(RoleEnum.SUPER_ADMIN),
  validation(updatePlanSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Subscription plan updated",
      data: await updatePlan(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/plans/:id/sync-subscribers",
  authorization(RoleEnum.SUPER_ADMIN),
  validation(syncPlanFeaturesSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Plan features synchronized to active subscribers",
      data: await syncPlanFeaturesToSubscribers(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.get("/my", authorization(RoleEnum.OWNER), async (req, res) =>
  successResponse({ res, data: await getMySubscription(req.user.ownerId) }),
);

router.get(
  "/cash-collections",
  authorization(RoleEnum.SUPER_ADMIN),
  validation(listCashCollectionsSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listCashCollections(req.validated.query),
    }),
);

router.get(
  "/",
  authorization(RoleEnum.SUPER_ADMIN),
  validation(listSubscriptionsSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listSubscriptions(req.validated.query),
    }),
);

router.post(
  "/",
  authorization(RoleEnum.SUPER_ADMIN),
  fileUploadMiddleware({ fieldName: "voucher", required: false }),
  validation(createSubscriptionSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Subscription activated and cash collection recorded",
      data: await assignSubscriptionWithCash(
        req.validated.body,
        req.uploadedFile,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/:id/renew",
  authorization(RoleEnum.SUPER_ADMIN),
  fileUploadMiddleware({ fieldName: "voucher", required: false }),
  validation(renewSubscriptionSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Subscription renewed and cash collection recorded",
      data: await renewSubscription(
        req.validated.params.id,
        req.validated.body,
        req.uploadedFile,
        req.user,
        req.ip,
      ),
    }),
);

router.patch(
  "/:id/status",
  authorization(RoleEnum.SUPER_ADMIN),
  validation(subscriptionStatusSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Subscription status updated",
      data: await setSubscriptionStatus(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

export default router;
