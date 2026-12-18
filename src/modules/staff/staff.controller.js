import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { PERMISSION_CATEGORIES } from "../../common/permissions.catalog.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  subscriptionGuardMiddleware as subscriptionGuard,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  createStaffSchema,
  listStaffSchema,
  resetStaffPasswordSchema,
  staffGeofenceSchema,
  staffIdSchema,
  staffStatusSchema,
  updateStaffSchema,
} from "../../schema/staff/staff.schema.js";
import {
  createStaff,
  getStaff,
  listStaff,
  resetStaffPassword,
  setStaffGeofence,
  setStaffStatus,
  updateStaff,
} from "./staff.service.js";

const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER));

router.get("/", validation(listStaffSchema), async (req, res) =>
  successResponse({ res, data: await listStaff(req.validated.query, req.user) }),
);

router.get("/permissions/catalog", async (req, res) =>
  successResponse({ res, data: PERMISSION_CATEGORIES }),
);

router.post(
  "/",
  subscriptionGuard({ write: true }),
  validation(createStaffSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Staff member created",
      data: await createStaff(req.validated.body, req.user, req.ip),
    }),
);

router.get("/:id", validation(staffIdSchema), async (req, res) =>
  successResponse({
    res,
    data: await getStaff(req.validated.params.id, req.user),
  }),
);

router.patch(
  "/:id",
  subscriptionGuard({ write: true }),
  validation(updateStaffSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Staff member updated",
      data: await updateStaff(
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
  validation(staffStatusSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Staff status updated",
      data: await setStaffStatus(
        req.validated.params.id,
        req.validated.body.status,
        req.user,
        req.ip,
      ),
    }),
);

router.patch(
  "/:id/geofence",
  subscriptionGuard({ write: true }),
  validation(staffGeofenceSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "User geofencing policy updated",
      data: await setStaffGeofence(
        req.validated.params.id,
        req.validated.body.geofenceEnabled,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/:id/reset-password",
  subscriptionGuard({ write: true }),
  validation(resetStaffPasswordSchema),
  async (req, res) => {
    await resetStaffPassword(
      req.validated.params.id,
      req.validated.body,
      req.user,
      req.ip,
    );
    return successResponse({
      res,
      message: "Password reset and active staff sessions revoked",
    });
  },
);

export default router;
