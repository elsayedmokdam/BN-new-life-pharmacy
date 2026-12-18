import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  subscriptionGuardMiddleware as subscriptionGuard,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  branchIdSchema,
  branchStatusSchema,
  compareBranchesSchema,
  createBranchSchema,
  listBranchesSchema,
  updateBranchGeofenceSchema,
  updateBranchSchema,
} from "../../schema/branch/branch.schema.js";
import {
  compareBranches,
  createBranch,
  getBranch,
  getBranchGeofence,
  listBranches,
  setBranchStatus,
  updateBranch,
  updateBranchGeofence,
} from "./branch.service.js";

const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF));

router.get("/", validation(listBranchesSchema), async (req, res) =>
  successResponse({ res, data: await listBranches(req.validated.query, req.user) }),
);

router.get(
  "/compare",
  authorization(RoleEnum.OWNER),
  subscriptionGuard({ feature: "multiBranchAnalytics" }),
  validation(compareBranchesSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await compareBranches(req.validated.query, req.user),
    }),
);

router.post(
  "/",
  authorization(RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  validation(createBranchSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Branch created",
      data: await createBranch(req.validated.body, req.user, req.ip),
    }),
);

router.get("/:id", validation(branchIdSchema), async (req, res) =>
  successResponse({
    res,
    data: await getBranch(req.validated.params.id, req.user),
  }),
);

router.get("/:id/geofence", validation(branchIdSchema), async (req, res) =>
  successResponse({
    res,
    data: await getBranchGeofence(req.validated.params.id, req.user, req.ip),
  }),
);

router.patch(
  "/:id/geofence",
  subscriptionGuard({ write: true }),
  validation(updateBranchGeofenceSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Branch geofencing updated",
      data: await updateBranchGeofence(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.patch(
  "/:id",
  authorization(RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  validation(updateBranchSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Branch updated",
      data: await updateBranch(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.patch(
  "/:id/status",
  authorization(RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  validation(branchStatusSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Branch status updated",
      data: await setBranchStatus(
        req.validated.params.id,
        req.validated.body.status,
        req.user,
        req.ip,
      ),
    }),
);

export default router;
