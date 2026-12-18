import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  requirePermission,
  subscriptionGuardMiddleware as subscriptionGuard,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  assignableDeliveryPersonnelSchema,
  createDeliveryPersonSchema,
  listDeliveryPersonnelSchema,
  toggleDeliveryPersonStatusSchema,
  updateDeliveryPersonSchema,
} from "../../schema/delivery/delivery.schema.js";
import {
  createDeliveryPerson,
  listAssignableDeliveryPersonnel,
  listDeliveryPersonnel,
  toggleDeliveryPersonStatus,
  updateDeliveryPerson,
} from "./deliveryPerson.service.js";

const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF));

router.get(
  "/assignable",
  validation(assignableDeliveryPersonnelSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listAssignableDeliveryPersonnel(req.validated.query, req.user),
    }),
);

router.get(
  "/",
  requirePermission("canManageDeliveryPersonnel"),
  validation(listDeliveryPersonnelSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listDeliveryPersonnel(req.validated.query, req.user),
    }),
);

router.post(
  "/",
  subscriptionGuard({ write: true }),
  requirePermission("canManageDeliveryPersonnel"),
  validation(createDeliveryPersonSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Delivery person created",
      data: await createDeliveryPerson(req.validated.body, req.user, req.ip),
    }),
);

router.patch(
  "/:id",
  subscriptionGuard({ write: true }),
  requirePermission("canManageDeliveryPersonnel"),
  validation(updateDeliveryPersonSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Delivery person updated",
      data: await updateDeliveryPerson(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.patch(
  "/:id/status",
  subscriptionGuard({ write: true }),
  requirePermission("canManageDeliveryPersonnel"),
  validation(toggleDeliveryPersonStatusSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Delivery person status updated",
      data: await toggleDeliveryPersonStatus(
        req.validated.params.id,
        req.validated.body.isActive,
        req.user,
        req.ip,
      ),
    }),
);

export default router;
