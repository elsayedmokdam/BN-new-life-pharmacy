import { Router } from "express";
import { ActivityActionEnum, RoleEnum } from "../../common/enum/index.js";
import {
  BadRequestException,
  ForbiddenException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { ALLOWED_LOGO_MIMES } from "../../common/utils/imageDimensions.util.js";
import { generateRateLimiter, successResponse } from "../../common/utils/index.js";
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
  updatePlatformContactSchema,
  updatePlatformSettingsSchema,
  updateWorkspaceVisibilitySchema,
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
  getAdminPlatformContact,
  getPublicPlatformContact,
  updatePlatformContact,
} from "./platformContact.service.js";
import {
  DEFAULT_FORECASTING_CONFIG,
} from "../inventory/forecasting.calc.js";
import {
  isInventoryForecastingEnabledForOwner,
  recalculateForecastsForOwner,
} from "../inventory/forecasting.service.js";
import {
  getPlatformSettings,
  getTenantSettings,
} from "./settings.service.js";
import {
  getOwnerWorkspaceVisibility,
  resetOwnerWorkspaceVisibility,
  updateOwnerWorkspaceVisibility,
} from "./workspaceVisibility.service.js";

const router = Router();

// Strictly public-only contact channels for Sign-In page (controlled by showOnSignInPage)
router.get(
  "/public/contact",
  generateRateLimiter({ ttl: 5, limit: 120 }),
  async (req, res) =>
    successResponse({
      res,
      data: await getPublicPlatformContact({ forSignIn: true }),
    }),
);

router.use(authentication());

router.get(
  "/platform/contact",
  authorization(RoleEnum.SUPER_ADMIN, RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF),
  async (req, res) => {
    const data =
      req.user.role === RoleEnum.SUPER_ADMIN
        ? await getAdminPlatformContact()
        : await getPublicPlatformContact({ forSignIn: false });
    return successResponse({ res, data });
  },
);

router.patch(
  "/platform/contact",
  authorization(RoleEnum.SUPER_ADMIN),
  validation(updatePlatformContactSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Platform contact settings updated",
      data: await updatePlatformContact(req.validated.body, req.user, req.ip),
    }),
);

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
  authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF),
  async (req, res) =>
    successResponse({
      res,
      data: await resolveTenantBranding(req.user.ownerId),
    }),
);

router.patch(
  "/profile",
  authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF),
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
  authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF),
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
  authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF),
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
  authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF),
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
  authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF),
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
    const f = s.forecasting || {};
    return successResponse({
      res,
      data: {
        defaultMinStockThreshold: s.defaultMinStockThreshold,
        slowStockDays: s.slowStockDays,
        expiryAlertDays: s.expiryAlertDays,
        costPolicy: s.costPolicy,
        defaultMaxDiscountBps: s.defaultMaxDiscountBps ?? 1000,
        allowAnonymousReturns: s.allowAnonymousReturns ?? true,
        forecasting: {
          analysisPeriodDays:
            f.analysisPeriodDays ?? DEFAULT_FORECASTING_CONFIG.analysisPeriodDays,
          approachingLowDays:
            f.approachingLowDays ?? DEFAULT_FORECASTING_CONFIG.approachingLowDays,
          warningDays: f.warningDays ?? DEFAULT_FORECASTING_CONFIG.warningDays,
          criticalDays: f.criticalDays ?? DEFAULT_FORECASTING_CONFIG.criticalDays,
          weights:
            Array.isArray(f.weights) && f.weights.length === 3
              ? f.weights
              : DEFAULT_FORECASTING_CONFIG.weights,
          defaultLeadTimeDays:
            f.defaultLeadTimeDays ??
            DEFAULT_FORECASTING_CONFIG.defaultLeadTimeDays,
          defaultSafetyStockDays:
            f.defaultSafetyStockDays ??
            DEFAULT_FORECASTING_CONFIG.defaultSafetyStockDays,
          defaultReorderCoverageDays:
            f.defaultReorderCoverageDays ??
            DEFAULT_FORECASTING_CONFIG.defaultReorderCoverageDays,
        },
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
    const { forecasting, ...restBody } = req.validated.body;
    const setPayload = { ...restBody, updatedBy: req.user._id };

    if (forecasting) {
      const forecastingEntitled = await isInventoryForecastingEnabledForOwner(
        req.user.ownerId,
      );
      if (!forecastingEntitled) {
        throw ForbiddenException({
          message:
            "Feature 'inventoryForecasting' is not included in your current subscription plan",
          issues: {
            code: "FEATURE_NOT_IN_PLAN",
            feature: "inventoryForecasting",
          },
        });
      }
      const merged = {
        ...(before.forecasting || {}),
        ...forecasting,
      };
      const crit = merged.criticalDays ?? DEFAULT_FORECASTING_CONFIG.criticalDays;
      const warn = merged.warningDays ?? DEFAULT_FORECASTING_CONFIG.warningDays;
      const appr =
        merged.approachingLowDays ?? DEFAULT_FORECASTING_CONFIG.approachingLowDays;
      if (!(crit < warn && warn < appr)) {
        throw BadRequestException({
          message:
            "Coverage thresholds must satisfy: Critical < Warning < Approaching Low",
        });
      }
      for (const [k, v] of Object.entries(forecasting)) {
        if (v !== undefined) {
          setPayload[`forecasting.${k}`] = v;
        }
      }
    }

    const updated = await SettingModel.findOneAndUpdate(
      { scope: "tenant", ownerId: req.user.ownerId },
      { $set: setPayload },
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
        forecasting: before.forecasting,
      },
      newValues: req.validated.body,
      ip: req.ip,
    });

    if (forecasting) {
      // Non-blocking background refresh so updated coverage thresholds take effect immediately
      recalculateForecastsForOwner(req.user.ownerId).catch((e) =>
        console.error("Forecast recalculation after settings update failed:", e.message),
      );
    }

    return successResponse({
      res,
      message: "Inventory settings updated",
      data: updated,
    });
  },
);

// Owner Workspace Customization (Hide & Restore Eligible Application Sections)
router.get(
  "/workspace-visibility",
  authorization(RoleEnum.OWNER),
  async (req, res) =>
    successResponse({
      res,
      data: await getOwnerWorkspaceVisibility(req.user.ownerId),
    }),
);

router.patch(
  "/workspace-visibility",
  authorization(RoleEnum.OWNER),
  validation(updateWorkspaceVisibilitySchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Workspace visibility preferences updated",
      data: await updateOwnerWorkspaceVisibility(
        req.user.ownerId,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/workspace-visibility/reset",
  authorization(RoleEnum.OWNER),
  async (req, res) =>
    successResponse({
      res,
      message: "Workspace visibility reset to defaults",
      data: await resetOwnerWorkspaceVisibility(
        req.user.ownerId,
        req.user,
        req.ip,
      ),
    }),
);

export default router;
