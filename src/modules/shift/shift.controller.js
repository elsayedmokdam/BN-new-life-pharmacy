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
import { idSchema } from "../../schema/common/common.schema.js";
import {
  createShiftScheduleSchema,
  excuseAttendanceSchema,
  listAttendanceSchema,
  listShiftSchedulesSchema,
  updateShiftScheduleSchema,
} from "../../schema/shift/schedule.schema.js";
import {
  cashMovementSchema,
  currentShiftSchema,
  handoverShiftSchema,
  listHandoversSchema,
  listShiftsSchema,
  openShiftSchema,
} from "../../schema/shift/shift.schema.js";
import {
  excuseShiftAttendance,
  listShiftAttendance,
} from "./attendance.service.js";
import {
  createShiftSchedule,
  deactivateShiftSchedule,
  listShiftSchedules,
  updateShiftSchedule,
} from "./schedule.service.js";
import {
  getCurrentShift,
  getShiftDetail,
  listHandovers,
  listShifts,
  openShift,
  recordCashMovement,
  submitBlindHandover,
} from "./shift.service.js";

const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF));

router.get("/current", validation(currentShiftSchema), async (req, res) =>
  successResponse({
    res,
    data: await getCurrentShift(req.validated.query, req.user),
  }),
);

router.post(
  "/open",
  subscriptionGuard({ write: true }),
  validation(openShiftSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Shift opened",
      data: await openShift(req.validated.body, req.user, req.ip),
    }),
);

// OWNER ONLY: Cash Handover Discrepancies & Full Shift History (BR-12)
router.get(
  "/handovers",
  authorization(RoleEnum.OWNER),
  validation(listHandoversSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listHandovers(req.validated.query, req.user),
    }),
);

router.get(
  "/",
  authorization(RoleEnum.OWNER),
  validation(listShiftsSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listShifts(req.validated.query, req.user),
    }),
);

router.get(
  "/schedules",
  requirePermission("canManageShiftSchedules"),
  validation(listShiftSchedulesSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listShiftSchedules(req.validated.query, req.user),
    }),
);

router.post(
  "/schedules",
  subscriptionGuard({ write: true }),
  requirePermission("canManageShiftSchedules"),
  validation(createShiftScheduleSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Shift schedule created",
      data: await createShiftSchedule(req.validated.body, req.user, req.ip),
    }),
);

router.patch(
  "/schedules/:id",
  subscriptionGuard({ write: true }),
  requirePermission("canManageShiftSchedules"),
  validation(updateShiftScheduleSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Shift schedule updated",
      data: await updateShiftSchedule(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.delete(
  "/schedules/:id",
  subscriptionGuard({ write: true }),
  requirePermission("canManageShiftSchedules"),
  validation(idSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Shift schedule deactivated",
      data: await deactivateShiftSchedule(
        req.validated.params.id,
        req.user,
        req.ip,
      ),
    }),
);

router.get(
  "/attendance",
  requirePermission("canManageShiftSchedules"),
  validation(listAttendanceSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listShiftAttendance(req.validated.query, req.user),
    }),
);

router.patch(
  "/attendance/:id/excuse",
  subscriptionGuard({ write: true }),
  authorization(RoleEnum.OWNER),
  validation(excuseAttendanceSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Attendance record excused",
      data: await excuseShiftAttendance(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.get(
  "/:id",
  authorization(RoleEnum.OWNER),
  validation(idSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getShiftDetail(req.validated.params.id, req.user),
    }),
);

router.post(
  "/:id/cash-movements",
  subscriptionGuard({ write: true }),
  validation(cashMovementSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Cash movement recorded",
      data: await recordCashMovement(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/:id/handover",
  subscriptionGuard({ write: true }),
  validation(handoverShiftSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Cash handover submitted",
      data: await submitBlindHandover(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

export default router;
