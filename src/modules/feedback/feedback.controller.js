import { Router } from "express";
import { z } from "zod";
import {
  FeedbackCategoryEnum,
  FeedbackStatusEnum,
  RoleEnum,
} from "../../common/enum/index.js";
import { generateRateLimiter, successResponse } from "../../common/utils/index.js";
import { generalValidationFields as f } from "../../common/validation.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  listAdminFeedback,
  listMyFeedback,
  submitFeedback,
  updateAdminFeedback,
} from "./feedback.service.js";

const createFeedbackSchema = () =>
  z.object({
    body: z.strictObject({
      category: z
        .enum(Object.values(FeedbackCategoryEnum))
        .default(FeedbackCategoryEnum.FEATURE_REQUEST),
      title: z.string().trim().min(3).max(200),
      description: z.string().trim().min(10).max(3000),
      moduleArea: z.string().trim().max(80).optional(),
    }),
    headers: f.header(),
  });

const updateFeedbackSchema = (lang) =>
  z.object({
    params: z.object({ id: f.mongoId(lang) }),
    body: z.strictObject({
      status: z.enum(Object.values(FeedbackStatusEnum)).optional(),
      category: z.enum(Object.values(FeedbackCategoryEnum)).optional(),
      internalNote: z.string().trim().min(1).max(1500).optional(),
      adminResponse: z.string().trim().max(1500).nullable().optional(),
    }),
    headers: f.header(),
  });

const router = Router();
router.use(authentication());

router.post(
  "/",
  authorization(RoleEnum.OWNER),
  generateRateLimiter({
    ttl: 60,
    limit: 15,
    message: "Too many feedback submissions. Please wait before trying again.",
  }),
  validation(createFeedbackSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Feedback submitted",
      data: await submitFeedback(req.validated.body, req.user, req.ip),
    }),
);

router.get("/my", authorization(RoleEnum.OWNER), async (req, res) =>
  successResponse({
    res,
    data: await listMyFeedback(req.user.ownerId, req.query),
  }),
);

router.get("/", authorization(RoleEnum.SUPER_ADMIN), async (req, res) =>
  successResponse({ res, data: await listAdminFeedback(req.query) }),
);

router.patch(
  "/:id",
  authorization(RoleEnum.SUPER_ADMIN),
  validation(updateFeedbackSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Feedback updated",
      data: await updateAdminFeedback(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

export default router;
