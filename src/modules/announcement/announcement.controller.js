import { Router } from "express";
import { z } from "zod";
import {
  AnnouncementPriorityEnum,
  AnnouncementStatusEnum,
  AnnouncementTargetScopeEnum,
  AnnouncementTypeEnum,
  RoleEnum,
} from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import { generalValidationFields as f } from "../../common/validation.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import { idSchema } from "../../schema/common/common.schema.js";
import {
  createAdminAnnouncement,
  dismissAnnouncement,
  listActiveAnnouncementsForUser,
  listAdminAnnouncements,
  markAnnouncementRead,
  updateAdminAnnouncement,
} from "./announcement.service.js";

const createAnnouncementSchema = (lang) =>
  z.object({
    body: z.strictObject({
      title: z.string().trim().min(2).max(200),
      titleAr: z.string().trim().max(200).nullable().optional(),
      body: z.string().trim().min(5).max(3000),
      bodyAr: z.string().trim().max(3000).nullable().optional(),
      type: z
        .enum(Object.values(AnnouncementTypeEnum))
        .default(AnnouncementTypeEnum.PLATFORM_UPDATE),
      priority: z
        .enum(Object.values(AnnouncementPriorityEnum))
        .default(AnnouncementPriorityEnum.INFO),
      targetScope: z
        .enum(Object.values(AnnouncementTargetScopeEnum))
        .default(AnnouncementTargetScopeEnum.ALL),
      targetPlanIds: z.array(f.mongoId(lang)).optional().default([]),
      targetOwnerIds: z.array(f.mongoId(lang)).optional().default([]),
      actionUrl: z.string().trim().max(240).nullable().optional(),
      actionLabel: z.string().trim().max(80).nullable().optional(),
      actionLabelAr: z.string().trim().max(80).nullable().optional(),
      publishAt: z.string().optional(),
      expiresAt: z.string().nullable().optional(),
      status: z
        .enum(Object.values(AnnouncementStatusEnum))
        .default(AnnouncementStatusEnum.PUBLISHED),
    }),
    headers: f.header(),
  });

const updateAnnouncementSchema = (lang) =>
  z.object({
    params: z.object({ id: f.mongoId(lang) }),
    body: createAnnouncementSchema(lang).shape.body.partial(),
    headers: f.header(),
  });

const router = Router();
router.use(authentication());

// Owner & Staff active feed (exempt from subscription guard)
router.get(
  "/active",
  authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF, RoleEnum.SUPER_ADMIN),
  async (req, res) =>
    successResponse({
      res,
      data: await listActiveAnnouncementsForUser(req.user, {
        includeDismissed: req.query.includeDismissed === "true",
      }),
    }),
);

router.post(
  "/:id/read",
  authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF, RoleEnum.SUPER_ADMIN),
  validation(idSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await markAnnouncementRead(req.validated.params.id, req.user),
    }),
);

router.post(
  "/:id/dismiss",
  authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF, RoleEnum.SUPER_ADMIN),
  validation(idSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await dismissAnnouncement(req.validated.params.id, req.user),
    }),
);

// Super Admin CRUD
router.get("/", authorization(RoleEnum.SUPER_ADMIN), async (req, res) =>
  successResponse({ res, data: await listAdminAnnouncements(req.query) }),
);

router.post(
  "/",
  authorization(RoleEnum.SUPER_ADMIN),
  validation(createAnnouncementSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Announcement created",
      data: await createAdminAnnouncement(req.validated.body, req.user, req.ip),
    }),
);

router.patch(
  "/:id",
  authorization(RoleEnum.SUPER_ADMIN),
  validation(updateAnnouncementSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Announcement updated",
      data: await updateAdminAnnouncement(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

export default router;
