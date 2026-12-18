import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  subscriptionGuardMiddleware as subscriptionGuard,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import { dashboardSchema } from "../../schema/common/common.schema.js";
import { medicineProfitabilitySchema } from "../../schema/dashboard/profitability.schema.js";
import {
  adminDashboard,
  ownerDashboard,
  staffDashboard,
} from "./dashboard.service.js";
import { getAdminPlatformAnalytics } from "./adminAnalytics.service.js";
import { getMedicineProfitabilityAnalytics } from "./profitability.service.js";

const router = Router();
router.use(authentication());

router.get(
  "/admin",
  authorization(RoleEnum.SUPER_ADMIN),
  async (req, res) => successResponse({ res, data: await adminDashboard() }),
);

router.get(
  "/admin/analytics",
  authorization(RoleEnum.SUPER_ADMIN),
  async (req, res) =>
    successResponse({ res, data: await getAdminPlatformAnalytics() }),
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
  "/owner/medicine-profitability",
  authorization(RoleEnum.OWNER),
  subscriptionGuard({ feature: "medicineProfitabilityAnalytics", write: false }),
  validation(medicineProfitabilitySchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getMedicineProfitabilityAnalytics(
        req.validated.query,
        req.user,
      ),
    }),
);

router.get(
  "/staff",
  authorization(RoleEnum.STAFF, RoleEnum.BRANCH_ADMIN, RoleEnum.OWNER),
  validation(dashboardSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await staffDashboard(req.validated.query, req.user),
    }),
);

export default router;
