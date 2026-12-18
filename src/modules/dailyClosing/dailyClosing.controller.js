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
  createDailyClosingSchema,
  dailyClosingIdSchema,
  listDailyClosingsSchema,
  previewDailyClosingSchema,
  reopenDailyClosingSchema,
} from "../../schema/dailyClosing/dailyClosing.schema.js";
import {
  getDailyClosing,
  listDailyClosings,
  previewDailyClosing,
  reopenDailyClosing,
  submitDailyClosing,
} from "./dailyClosing.service.js";
import { buildDailyClosingPdf } from "../sale/invoice.pdf.js";
import { resolveTenantBranding } from "../settings/branding.service.js";

const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF));

router.get(
  "/preview",
  requirePermission("canPerformDailyClosing"),
  validation(previewDailyClosingSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await previewDailyClosing(req.validated.query, req.user),
    }),
);

router.get(
  "/",
  requirePermission("canViewDailyFinancialReports"),
  validation(listDailyClosingsSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listDailyClosings(req.validated.query, req.user),
    }),
);

router.post(
  "/",
  subscriptionGuard({ write: true }),
  requirePermission("canPerformDailyClosing"),
  validation(createDailyClosingSchema),
  async (req, res) => {
    const result = await submitDailyClosing(req.validated.body, req.user, req.ip);
    return successResponse({
      res,
      status: result.duplicate ? 200 : 201,
      message: result.duplicate
        ? "Duplicate daily closing ignored"
        : "Daily closing completed",
      data: result.closing,
    });
  },
);

router.get(
  "/:id/pdf",
  requirePermission("canViewDailyFinancialReports"),
  validation(dailyClosingIdSchema),
  async (req, res) => {
    const closing = await getDailyClosing(req.validated.params.id, req.user);
    const branding = await resolveTenantBranding(req.user.ownerId, {
      includeLogoBuffer: true,
      branch:
        closing.branchId && typeof closing.branchId === "object"
          ? closing.branchId
          : null,
    });
    const lang = req.validated.query?.lang ?? "ar";
    const buffer = await buildDailyClosingPdf(closing, branding, lang);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${closing.closingNumber}.pdf"`,
    );
    return res.send(buffer);
  },
);

router.get(
  "/:id",
  requirePermission("canViewDailyFinancialReports"),
  validation(dailyClosingIdSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getDailyClosing(req.validated.params.id, req.user),
    }),
);

router.post(
  "/:id/reopen",
  subscriptionGuard({ write: true }),
  requirePermission("canReopenDailyClosing"),
  validation(reopenDailyClosingSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Daily closing reopened",
      data: await reopenDailyClosing(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

export default router;
