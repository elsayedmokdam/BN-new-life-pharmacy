import { Router } from "express";
import { ActivityActionEnum, RoleEnum } from "../../common/enum/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  updateBusinessSettingsSchema,
  updateInventorySettingsSchema,
  updatePlatformSettingsSchema,
} from "../../schema/settings/settings.schema.js";
import { SettingModel } from "../../DB/models/index.js";
import {
  getPlatformSettings,
  getTenantSettings,
} from "./settings.service.js";

const router = Router();
router.use(authentication());

router.get("/platform", authorization(RoleEnum.SUPER_ADMIN), async (req, res) =>
  successResponse({ res, data: await getPlatformSettings() }),
);

router.patch(
  "/platform",
  authorization(RoleEnum.SUPER_ADMIN),
  validation(updatePlatformSettingsSchema),
  async (req, res) => {
    const before = await getPlatformSettings();
    const updated = await SettingModel.findOneAndUpdate(
      { scope: "platform", ownerId: null },
      { $set: { ...req.validated.body, updatedBy: req.user._id } },
      { new: true },
    ).lean();
    await logActivity({
      userId: req.user._id,
      action: ActivityActionEnum.SETTINGS_UPDATED,
      entityType: "platform_settings",
      oldValues: before,
      newValues: req.validated.body,
      ip: req.ip,
    });
    return successResponse({
      res,
      message: "Platform settings updated",
      data: updated,
    });
  },
);

router.get(
  "/business",
  authorization(RoleEnum.OWNER, RoleEnum.STAFF),
  async (req, res) => {
    const s = await getTenantSettings(req.user.ownerId);
    return successResponse({
      res,
      data: {
        businessName: s.businessName,
        businessPhone: s.businessPhone,
        businessAddress: s.businessAddress,
        currency: s.currency,
        timezone: s.timezone,
        weekStartDay: s.weekStartDay,
        defaultLanguage: s.defaultLanguage,
        defaultTheme: s.defaultTheme,
        receiptHeader: s.receiptHeader,
        receiptFooter: s.receiptFooter,
      },
    });
  },
);

router.patch(
  "/business",
  authorization(RoleEnum.OWNER),
  validation(updateBusinessSettingsSchema),
  async (req, res) => {
    const before = await getTenantSettings(req.user.ownerId);
    const updated = await SettingModel.findOneAndUpdate(
      { scope: "tenant", ownerId: req.user.ownerId },
      { $set: { ...req.validated.body, updatedBy: req.user._id } },
      { new: true },
    ).lean();
    await logActivity({
      userId: req.user._id,
      ownerId: req.user.ownerId,
      action: ActivityActionEnum.SETTINGS_UPDATED,
      entityType: "business_settings",
      oldValues: {
        businessName: before.businessName,
        currency: before.currency,
        timezone: before.timezone,
      },
      newValues: req.validated.body,
      ip: req.ip,
    });
    return successResponse({
      res,
      message: "Business settings updated",
      data: updated,
    });
  },
);

router.get(
  "/inventory",
  authorization(RoleEnum.OWNER),
  async (req, res) => {
    const s = await getTenantSettings(req.user.ownerId);
    return successResponse({
      res,
      data: {
        defaultMinStockThreshold: s.defaultMinStockThreshold,
        slowStockDays: s.slowStockDays,
        expiryAlertDays: s.expiryAlertDays,
        costPolicy: s.costPolicy,
        defaultMaxDiscountBps: s.defaultMaxDiscountBps ?? 1000,
        allowAnonymousReturns: s.allowAnonymousReturns ?? true,
      },
    });
  },
);

router.patch(
  "/inventory",
  authorization(RoleEnum.OWNER),
  validation(updateInventorySettingsSchema),
  async (req, res) => {
    const before = await getTenantSettings(req.user.ownerId);
    const updated = await SettingModel.findOneAndUpdate(
      { scope: "tenant", ownerId: req.user.ownerId },
      { $set: { ...req.validated.body, updatedBy: req.user._id } },
      { new: true },
    ).lean();
    await logActivity({
      userId: req.user._id,
      ownerId: req.user.ownerId,
      action: ActivityActionEnum.SETTINGS_UPDATED,
      entityType: "inventory_settings",
      oldValues: {
        defaultMinStockThreshold: before.defaultMinStockThreshold,
        slowStockDays: before.slowStockDays,
        expiryAlertDays: before.expiryAlertDays,
      },
      newValues: req.validated.body,
      ip: req.ip,
    });
    return successResponse({
      res,
      message: "Inventory settings updated",
      data: updated,
    });
  },
);

export default router;
