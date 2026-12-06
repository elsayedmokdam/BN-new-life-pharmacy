import { Router } from "express";
import { z } from "zod";
import { RoleEnum } from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import { generalValidationFields as f } from "../../common/validation.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  getOwnerOnboardingStatus,
  ONBOARDING_STEP_KEYS,
  updateOwnerOnboardingPreferences,
} from "./onboarding.service.js";

const updateOnboardingPrefsSchema = () =>
  z.object({
    body: z.strictObject({
      welcomeSeen: z.boolean().optional(),
      dismiss: z.boolean().optional(),
      resume: z.boolean().optional(),
      skipStep: z.enum(ONBOARDING_STEP_KEYS).optional(),
      unskipStep: z.enum(ONBOARDING_STEP_KEYS).optional(),
    }),
    headers: f.header(),
  });

const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER));

router.get("/status", async (req, res) =>
  successResponse({
    res,
    data: await getOwnerOnboardingStatus(req.user.ownerId),
  }),
);

router.patch(
  "/preferences",
  validation(updateOnboardingPrefsSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Onboarding preferences updated",
      data: await updateOwnerOnboardingPreferences(
        req.user.ownerId,
        req.validated.body,
      ),
    }),
);

export default router;
