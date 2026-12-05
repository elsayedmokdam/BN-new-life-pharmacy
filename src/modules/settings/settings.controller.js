import { Router } from "express";
import { ActivityActionEnum, RoleEnum } from "../../common/enum/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { ALLOWED_LOGO_MIMES } from "../../common/utils/imageDimensions.util.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  fileUploadMiddleware,
  requirePermission,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  updateBusinessSettingsSchema,
  updateInventorySettingsSchema,
  updatePharmacyProfileSchema,
  updatePlatformSettingsSchema,
} from "../../schema/settings/settings.schema.js";
import { SettingModel } from "../../DB/models/index.js";
import {
  buildPharmacyProfileDto,
  deletePharmacyLogo,
  resolveTenantBranding,
  updatePharmacyProfile,
  uploadPharmacyLogo,
} from "./branding.service.js";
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
  "/profile",
  authorization(RoleEnum.OWNER, RoleEnum.STAFF),
  async (req, res) =>
    successResponse({
      res,
      data: await resolveTenantBranding(req.user.ownerId),
    }),
);

router.patch(
  "/profile",
  authorization(RoleEnum.OWNER, RoleEnum.STAFF),
  requirePermission("canManageSettings"),
  validation(updatePharmacyProfileSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Pharmacy profile updated",
      data: await updatePharmacyProfile(req.validated.body, req.user, req.ip),
    }),
);

router.post(
  "/profile/logo",
  authorization(RoleEnum.OWNER, RoleEnum.STAFF),
  requirePermission("canManageSettings"),
  fileUploadMiddleware({
    fieldName: "logo",
    allowedMimes: ALLOWED_LOGO_MIMES,
    required: true,
    maxMb: 2,
  }),
  async (req, res) =>
    successResponse({
      res,
      message: "Pharmacy logo uploaded",
      data: await uploadPharmacyLogo(req.uploadedFile, req.user, req.ip),
    }),
);

router.delete(
  "/profile/logo",
  authorization(RoleEnum.OWNER, RoleEnum.STAFF),
  requirePermission("canManageSettings"),
  async (req, res) =>
    successResponse({
      res,
      message: "Pharmacy logo removed",
      data: await deletePharmacyLogo(req.user, req.ip),
    }),
);

router.get(
  "/business",
  authorization(RoleEnum.OWNER, RoleEnum.STAFF),
  async (req, res) => {
    const s = await getTenantSettings(req.user.ownerId);
    return successResponse({
      res,
      data: buildPharmacyProfileDto(s),
    });
  },
);

router.patch(
  "/business",
  authorization(RoleEnum.OWNER, RoleEnum.STAFF),
  requirePermission("canManageSettings"),
  validation(updateBusinessSettingsSchema),
  async (req, res) => {
    const before = await getTenantSettings(req.user.ownerId);
    const body = { ...req.validated.body };
    if (body.displayName && !body.businessName) {
      body.businessName = body.displayName;
    }
    delete body.displayName;
    const updated = await SettingModel.findOneAndUpdate(
      { scope: "tenant", ownerId: req.user.ownerId },
      { $set: { ...body, updatedBy: req.user._id } },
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
      newValues: body,
      ip: req.ip,
    });
    return successResponse({
      res,
      message: "Business settings updated",
      data: buildPharmacyProfileDto(updated),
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
