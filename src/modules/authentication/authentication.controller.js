import { Router } from "express";
import {
  successResponse,
  generateRateLimiter,
} from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  changePasswordSchema,
  forgotPasswordSchema,
  geofenceEventSchema,
  loginSchema,
  resendOtpSchema,
  resendPasswordResetOtpSchema,
  resetPasswordSchema,
  updateProfileSchema,
  verifyGeofenceSchema,
  verifyOtpSchema,
  verifyPasswordResetOtpSchema,
} from "../../schema/auth/auth.schema.js";
import { idSchema } from "../../schema/common/common.schema.js";
import {
  extractLocationFromRequest,
  logClientGeofenceEvent,
  verifyUserGeofenceAccess,
} from "../geofence/geofence.service.js";
import {
  changePassword,
  forgotPassword,
  listMyLoginHistory,
  listMySessions,
  login,
  logout,
  me,
  resendOtp,
  resendPasswordResetOtp,
  resetPassword,
  revokeMySession,
  updateProfile,
  verifyOtp,
  verifyPasswordResetOtp,
} from "./authentication.service.js";

const router = Router();

const strict = generateRateLimiter({
  ttl: 15,
  limit: 30,
  message: "Too many attempts, please try again later",
});

router.post("/login", strict, validation(loginSchema), async (req, res) => {
  const location =
    req.validated.body.location ?? extractLocationFromRequest(req);
  const data = await login(
    { ...req.validated.body, location },
    {
      ip: req.ip,
      userAgent: req.get("user-agent"),
    },
  );
  return successResponse({
    res,
    data,
    message: data.mfaRequired
      ? "Verification code sent to your email"
      : "Login successful",
  });
});

router.post(
  "/verify-otp",
  strict,
  validation(verifyOtpSchema),
  async (req, res) => {
    const location =
      req.validated.body.location ?? extractLocationFromRequest(req);
    const data = await verifyOtp(
      { ...req.validated.body, location },
      {
        ip: req.ip,
        userAgent: req.get("user-agent"),
      },
    );
    return successResponse({ res, data, message: "Login successful" });
  },
);

router.post(
  "/resend-otp",
  strict,
  validation(resendOtpSchema),
  async (req, res) => {
    const data = await resendOtp(req.validated.body, req.ip);
    return successResponse({
      res,
      data,
      message: "A new verification code was sent",
    });
  },
);

router.post(
  "/forgot-password",
  strict,
  validation(forgotPasswordSchema),
  async (req, res) => {
    const data = await forgotPassword(req.validated.body.email, req.ip);
    return successResponse({
      res,
      data,
      message:
        "If an active account exists for this email, a password reset code has been sent",
    });
  },
);

router.post(
  "/verify-password-reset-otp",
  strict,
  validation(verifyPasswordResetOtpSchema),
  async (req, res) => {
    const data = await verifyPasswordResetOtp(req.validated.body);
    return successResponse({
      res,
      data,
      message: "Password reset code verified",
    });
  },
);

router.post(
  "/resend-password-reset-otp",
  strict,
  validation(resendPasswordResetOtpSchema),
  async (req, res) => {
    const data = await resendPasswordResetOtp(
      req.validated.body.challengeId,
      req.ip,
    );
    return successResponse({
      res,
      data,
      message: "A new password reset code was sent",
    });
  },
);

router.post(
  "/reset-password",
  strict,
  validation(resetPasswordSchema),
  async (req, res) => {
    await resetPassword(req.validated.body, req.ip);
    return successResponse({ res, message: "Password reset successfully" });
  },
);

router.post(
  "/logout",
  authentication({ skipGeofence: true }),
  async (req, res) => {
    await logout(req, req.ip);
    return successResponse({ res, message: "Logout successful" });
  },
);

router.get(
  "/me",
  authentication({ skipGeofence: true }),
  async (req, res) => successResponse({ res, data: await me(req.user) }),
);

router.post(
  "/geofence/verify",
  authentication({ skipGeofence: true }),
  validation(verifyGeofenceSchema),
  async (req, res) => {
    const location =
      req.validated.body.location ?? extractLocationFromRequest(req);
    const result = await verifyUserGeofenceAccess({
      user: req.user,
      reportedLocation: location,
      targetBranchId: req.validated.body.branchId ?? null,
      context: "session_monitor",
      ip: req.ip,
      userAgent: req.get("user-agent"),
      throwOnDeny: false,
    });
    return successResponse({
      res,
      data: {
        allowed: result.allowed,
        exempt: result.exempt,
        geofenceActive: result.geofenceActive,
        code: result.code,
        message: result.message,
        checkedBranchId: result.checkedBranchId,
        measuredAccuracyMeters: result.measuredAccuracyMeters ?? null,
        requiredMaxAccuracyMeters: result.requiredMaxAccuracyMeters ?? null,
        allowedRadiusMeters: result.allowedRadiusMeters ?? null,
        verifiedAt: new Date().toISOString(),
      },
    });
  },
);

router.post(
  "/geofence/event",
  authentication({ skipGeofence: true }),
  validation(geofenceEventSchema),
  async (req, res) => {
    await logClientGeofenceEvent({
      user: req.user,
      eventType: req.validated.body.eventType,
      reason: req.validated.body.reason,
      branchId: req.validated.body.branchId ?? null,
      ip: req.ip,
      userAgent: req.get("user-agent"),
    });
    return successResponse({ res, message: "Geofence event recorded" });
  },
);

router.patch(
  "/profile",
  authentication(),
  validation(updateProfileSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Profile updated",
      data: await updateProfile(req.validated.body, req.user, req.ip),
    }),
);

router.patch(
  "/change-password",
  authentication(),
  validation(changePasswordSchema),
  async (req, res) => {
    await changePassword(req.validated.body, req, req.ip);
    return successResponse({ res, message: "Password changed successfully" });
  },
);

router.get("/sessions", authentication(), async (req, res) =>
  successResponse({
    res,
    data: await listMySessions(req.user._id, req.session._id),
  }),
);

router.delete(
  "/sessions/:id",
  authentication(),
  validation(idSchema),
  async (req, res) => {
    await revokeMySession(req.user._id, req.validated.params.id);
    return successResponse({ res, message: "Session revoked" });
  },
);

router.get("/login-history", authentication(), async (req, res) =>
  successResponse({
    res,
    data: await listMyLoginHistory(req.user._id, req.query),
  }),
);

export default router;
