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
  updateBranchSchema,
} from "../../schema/branch/branch.schema.js";
import {
  compareBranches,
  createBranch,
  getBranch,
  listBranches,
  setBranchStatus,
  updateBranch,
} from "./branch.service.js";

const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER, RoleEnum.STAFF));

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
