import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  subscriptionGuardMiddleware as subscriptionGuard,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import { updateNotificationSettingsSchema } from "../../schema/whatsapp/whatsapp.schema.js";
import {
  getNotificationSettings,
  sendDeadStockDigest,
  sendTestWhatsApp,
  updateNotificationSettings,
} from "./whatsapp.service.js";

const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER));

router.get("/settings", async (req, res) =>
  successResponse({
    res,
    data: await getNotificationSettings(req.user.ownerId),
  }),
);

router.patch(
  "/settings",
  validation(updateNotificationSettingsSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Notification & WhatsApp settings updated",
      data: await updateNotificationSettings(
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/test",
  subscriptionGuard({ feature: "whatsapp", write: true }),
  async (req, res) =>
    successResponse({
      res,
      message: "Test WhatsApp message dispatched",
      data: await sendTestWhatsApp(req.user),
    }),
);

router.post(
  "/send-dead-stock-now",
  subscriptionGuard({ feature: "whatsapp", write: true }),
  async (req, res) =>
    successResponse({
      res,
      message: "Dead-stock WhatsApp digest sent",
      data: await sendDeadStockDigest(req.user),
    }),
);

export default router;
