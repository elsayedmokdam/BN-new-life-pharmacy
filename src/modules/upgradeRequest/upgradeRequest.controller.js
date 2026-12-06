import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { generateRateLimiter, successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  fileUploadMiddleware,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import { idSchema } from "../../schema/common/common.schema.js";
import {
  cancelUpgradeRequestSchema,
  createUpgradeRequestSchema,
  fulfillUpgradeRequestSchema,
  listUpgradeRequestsSchema,
  updateUpgradeRequestSchema,
} from "../../schema/upgradeRequest/upgradeRequest.schema.js";
import {
  cancelMyUpgradeRequest,
  createUpgradeRequest,
  fulfillAdminUpgradeRequest,
  getAdminUpgradeRequestById,
  listAdminUpgradeRequests,
  listMyUpgradeRequests,
  updateAdminUpgradeRequest,
} from "./upgradeRequest.service.js";

const router = Router();
router.use(authentication());

// Owner routes (intentionally exempt from subscription guard so expired/grace Owners can request upgrades)
router.post(
  "/",
  authorization(RoleEnum.OWNER),
  generateRateLimiter({
    ttl: 60,
    limit: 10,
    message: "Too many upgrade requests. Please wait before trying again.",
  }),
  validation(createUpgradeRequestSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Subscription upgrade request submitted",
      data: await createUpgradeRequest(req.validated.body, req.user, req.ip),
    }),
);

router.get(
  "/my",
  authorization(RoleEnum.OWNER),
  validation(listUpgradeRequestsSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listMyUpgradeRequests(req.user.ownerId, req.validated.query),
    }),
);

router.patch(
  "/:id/cancel",
  authorization(RoleEnum.OWNER),
  validation(cancelUpgradeRequestSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Upgrade request cancelled",
      data: await cancelMyUpgradeRequest(
        req.validated.params.id,
        req.validated.body?.reason,
        req.user,
        req.ip,
      ),
    }),
);

// Super Admin routes
router.get(
  "/",
  authorization(RoleEnum.SUPER_ADMIN),
  validation(listUpgradeRequestsSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listAdminUpgradeRequests(req.validated.query),
    }),
);

router.get(
  "/:id",
  authorization(RoleEnum.SUPER_ADMIN),
  validation(idSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getAdminUpgradeRequestById(req.validated.params.id),
    }),
);

router.patch(
  "/:id",
  authorization(RoleEnum.SUPER_ADMIN),
  validation(updateUpgradeRequestSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Upgrade request updated",
      data: await updateAdminUpgradeRequest(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/:id/fulfill",
  authorization(RoleEnum.SUPER_ADMIN),
  fileUploadMiddleware({ fieldName: "voucher", required: false }),
  validation(fulfillUpgradeRequestSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Upgrade request fulfilled and subscription activated",
      data: await fulfillAdminUpgradeRequest(
        req.validated.params.id,
        req.validated.body,
        req.uploadedFile,
        req.user,
        req.ip,
      ),
    }),
);

export default router;
