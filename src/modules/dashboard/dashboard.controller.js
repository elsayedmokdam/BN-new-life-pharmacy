import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import { dashboardSchema } from "../../schema/common/common.schema.js";
import {
  adminDashboard,
  ownerDashboard,
  staffDashboard,
} from "./dashboard.service.js";

const router = Router();
router.use(authentication());

router.get(
  "/admin",
  authorization(RoleEnum.SUPER_ADMIN),
  async (req, res) => successResponse({ res, data: await adminDashboard() }),
);

router.get(
  "/owner",
  authorization(RoleEnum.OWNER),
  validation(dashboardSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await ownerDashboard(req.validated.query, req.user),
    }),
);

router.get(
  "/staff",
  authorization(RoleEnum.STAFF, RoleEnum.OWNER),
  validation(dashboardSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await staffDashboard(req.validated.query, req.user),
    }),
);

export default router;
