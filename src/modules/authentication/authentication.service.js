import { timingSafeEqual } from "node:crypto";
import mongoose from "mongoose";
import {
  LOGIN_LOCK_MINUTES,
  MAX_LOGIN_ATTEMPTS,
  OTP_EXPIRES_IN,
  isWhatsappEnabled,
  OTP_MAX_ATTEMPTS,
  OTP_MAX_RESENDS,
  OTP_RESEND_COOLDOWN,
  SESSION_TTL_MINUTES,
} from "../../config.js";
import {
  ActivityActionEnum,
  isBranchScopedRole,
  RoleEnum,
  UserStatusEnum,
} from "../../common/enum/index.js";
import { resolveEffectivePermissions } from "../../common/permissions.catalog.js";
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  TooManyRequestsException,
  UnauthorizedException,
} from "../../common/exceptions/index.js";
import {
  compare,
  createOTP,
  hash,
  hashResetToken,
  hashSessionToken,
  randomToken,
} from "../../common/security/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import {
  otpEmail,
  passwordResetOtpEmail,
  sendEmail,
} from "../../common/services/mail.service.js";
import { buildMeta, parsePagination } from "../../common/utils/index.js";
import {
  LoginHistoryModel,
  OtpModel,
  PharmacyModel,
  SessionModel,
  StaffPharmacyModel,
  UserModel,
} from "../../DB/models/index.js";
import { getLatestTenantSubscription } from "../../middleware/subscription.middleware.js";
import { resolveTenantBranding } from "../settings/branding.service.js";
import { getOwnerWorkspaceVisibility } from "../settings/workspaceVisibility.service.js";
import {
  sanitizeBranchForRole,
  verifyUserGeofenceAccess,
} from "../geofence/geofence.service.js";

const INVALID_CREDENTIALS = "Invalid login credentials";
const INVALID_OTP = "Invalid or expired verification code";
const DUMMY_HASH =
  "$2b$12$C6UzMDM.H6dfI/f/IKcEeO5kP9wC1m8yQ5qS8Zt1m4W0y6bZ8n1uK";

const matchesTokenHash = (storedHash, token) => {
  const expected = Buffer.from(storedHash);
  const actual = Buffer.from(hashResetToken(token));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
};

const maskEmail = (email) => {
  const [u, d] = email.split("@");
  return `${u.slice(0, 2)}${"*".repeat(Math.max(1, u.length - 2))}@${d}`;
};

export const redirectForRole = (role) => {
  if (role === RoleEnum.SUPER_ADMIN) return "/admin/dashboard";
  if (role === RoleEnum.OWNER) return "/owner/dashboard";
  return "/staff/dashboard";
};

export const publicUser = (u) => ({
  _id: u._id,
  fullName: u.fullName,
  email: u.email,
  phone: u.phone,
  role: u.role,
  ownerId: u.ownerId ?? null,
  status: u.status,
  geofenceEnabled: isBranchScopedRole(u.role)
    ? typeof u.geofenceEnabled === "boolean"
      ? u.geofenceEnabled
      : null
    : undefined,
  permissions: isBranchScopedRole(u.role)
    ? resolveEffectivePermissions(u.permissions)
    : undefined,
  preferences: u.preferences ?? { language: "ar", theme: "system" },
  mfaEnabled: !!u.mfaEnabled,
  lastLoginAt: u.lastLoginAt,
});

const recordLoginAttempt = async ({
  userId,
  ownerId = null,
  email,
  success,
  reason,
  ip,
  userAgent,
}) => {
  await LoginHistoryModel.create({
    userId,
    ownerId,
    email,
    success,
    reason,
    ipAddress: ip,
    userAgent,
  }).catch(() => {});
};

const createSessionForUser = async (user, { ip, userAgent }) => {
  const token = randomToken(32);
  const now = new Date();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MINUTES * 60_000);
  await SessionModel.create({
    userId: user._id,
    sessionTokenHash: hashSessionToken(token),
    expiresAt,
    ipAddress: ip,
    userAgent,
  });
  await UserModel.updateOne({ _id: user._id }, { lastLoginAt: now });
  await recordLoginAttempt({
    userId: user._id,
    ownerId: user.ownerId ?? null,
    email: user.email,
    success: true,
    ip,
    userAgent,
  });
  await logActivity({
    userId: user._id,
    ownerId: user.ownerId ?? null,
    action: ActivityActionEnum.LOGIN,
    entityType: "user",
    entityId: user._id,
    ip,
    userAgent,
  });
  return {
    mfaRequired: false,
    access_token: token,
    expiresAt,
    user: publicUser(user),
    redirectTo: redirectForRole(user.role),
  };
};

const issueOtp = async ({ user, ip, existing, purpose = "login" }) => {
  const code = createOTP();
  const codeHash = await hash(code, 10);
  const expiresAt = new Date(Date.now() + OTP_EXPIRES_IN * 1000);

  let doc;
  if (existing) {
    doc = await OtpModel.findOneAndUpdate(
      {
        _id: existing._id,
        userId: user._id,
        purpose,
        usedAt: { $exists: false },
        resendCount: { $lt: OTP_MAX_RESENDS },
        expiresAt: { $gt: new Date() },
        lastSentAt: {
          $lte: new Date(Date.now() - OTP_RESEND_COOLDOWN * 1000),
        },
      },
      {
        codeHash,
        expiresAt,
        purpose,
        attempts: 0,
        lastSentAt: new Date(),
        $inc: { resendCount: 1 },
        $unset: { resetTokenHash: 1, resetAt: 1 },
      },
      { new: true },
    );
  } else {
    const outstanding = [
      { usedAt: { $exists: false } },
      ...(purpose === "password_reset"
        ? [{ resetTokenHash: { $exists: true } }]
        : []),
    ];
    await OtpModel.updateMany(
      { userId: user._id, purpose, $or: outstanding },
      { usedAt: new Date(), $unset: { resetTokenHash: 1, resetAt: 1 } },
    );
    doc = await OtpModel.create({
      userId: user._id,
      codeHash,
      expiresAt,
      purpose,
      ipAddress: ip,
    });
  }

  if (!doc) {
    throw TooManyRequestsException({
      message: "This verification code can no longer be resent",
    });
  }

  try {
    await sendEmail({
      to: user.email,
      ...(purpose === "password_reset"
        ? passwordResetOtpEmail({
            name: user.fullName,
            code,
            minutes: Math.ceil(OTP_EXPIRES_IN / 60),
          })
        : otpEmail({
            name: user.fullName,
            code,
            minutes: Math.ceil(OTP_EXPIRES_IN / 60),
          })),
    });
  } catch (deliveryError) {
    await OtpModel.updateOne(
      { _id: doc._id, codeHash },
      { usedAt: new Date(), $unset: { resetTokenHash: 1, resetAt: 1 } },
    ).catch(() => {});
    throw deliveryError;
  }
  return doc;
};

const challengeResponse = (user, otp) => ({
  mfaRequired: true,
  challengeId: otp._id,
  email: maskEmail(user.email),
  expiresInSeconds: OTP_EXPIRES_IN,
  resendAvailableInSeconds: OTP_RESEND_COOLDOWN,
});

export const login = async ({ email, password, location }, { ip, userAgent }) => {
  const user = await UserModel.findOne({ email }).select("+passwordHash");

  if (!user) {
    await compare(password, DUMMY_HASH).catch(() => {});
    await recordLoginAttempt({
      email,
      success: false,
      reason: "unknown email",
      ip,
      userAgent,
    });
    await logActivity({
      action: ActivityActionEnum.LOGIN_FAILED,
      newValues: { email },
      reason: "unknown email",
      ip,
    });
    throw UnauthorizedException({ message: INVALID_CREDENTIALS });
  }

  if (user.lockedUntil && user.lockedUntil > new Date()) {
    throw TooManyRequestsException({
      message: "Too many failed attempts, try again later",
    });
  }

  if (!(await compare(password, user.passwordHash))) {
    const attempts = (user.failedLoginAttempts ?? 0) + 1;
    const lock = attempts >= MAX_LOGIN_ATTEMPTS;
    await UserModel.updateOne(
      { _id: user._id },
      lock
        ? {
            failedLoginAttempts: 0,
            lockedUntil: new Date(Date.now() + LOGIN_LOCK_MINUTES * 60_000),
          }
        : { failedLoginAttempts: attempts },
    );
    await recordLoginAttempt({
      userId: user._id,
      ownerId: user.ownerId ?? null,
      email: user.email,
      success: false,
      reason: lock ? "wrong password - locked" : "wrong password",
      ip,
      userAgent,
    });
    await logActivity({
      userId: user._id,
      ownerId: user.ownerId ?? null,
      action: ActivityActionEnum.LOGIN_FAILED,
      entityType: "user",
      entityId: user._id,
      reason: lock ? "wrong password - account locked" : "wrong password",
      ip,
    });
    throw UnauthorizedException({ message: INVALID_CREDENTIALS });
  }

  if (user.status !== UserStatusEnum.ACTIVE) {
    throw ForbiddenException({ message: "This account has been deactivated" });
  }

  if (isBranchScopedRole(user.role)) {
    const owner = await UserModel.findById(user.ownerId)
      .select("status")
      .lean();
    if (!owner || owner.status !== UserStatusEnum.ACTIVE) {
      throw ForbiddenException({
        message: "Pharmacy owner account is currently inactive",
      });
    }

    // Server-enforced Geofencing check BEFORE creating any OTP challenge or session
    try {
      await verifyUserGeofenceAccess({
        user,
        reportedLocation: location ?? null,
        context: "login",
        ip,
        userAgent,
        throwOnDeny: true,
      });
    } catch (geoErr) {
      await recordLoginAttempt({
        userId: user._id,
        ownerId: user.ownerId ?? null,
        email: user.email,
        success: false,
        reason: geoErr.cause?.code || "geofence_blocked",
        ip,
        userAgent,
      });
      throw geoErr;
    }
  }

  await UserModel.updateOne(
    { _id: user._id },
    { failedLoginAttempts: 0, $unset: { lockedUntil: 1 } },
  );

  if (user.mfaEnabled) {
    const otp = await issueOtp({ user, ip });
    return challengeResponse(user, otp);
  }

  return createSessionForUser(user, { ip, userAgent });
};

export const verifyOtp = async (
  { challengeId, otp, location },
  { ip, userAgent },
) => {
  const doc = await OtpModel.findById(challengeId);
  const now = new Date();
  if (!doc || doc.purpose !== "login" || doc.usedAt || doc.expiresAt <= now)
    throw UnauthorizedException({ message: INVALID_OTP });
  if (doc.attempts >= OTP_MAX_ATTEMPTS) {
    await OtpModel.updateOne({ _id: doc._id }, { usedAt: now });
    throw TooManyRequestsException({
      message: "Too many wrong codes, please login again",
    });
  }

  if (!(await compare(otp, doc.codeHash))) {
    const updated = await OtpModel.findOneAndUpdate(
      { _id: doc._id },
      { $inc: { attempts: 1 } },
      { new: true },
    );
    await logActivity({
      userId: doc.userId,
      action: ActivityActionEnum.OTP_FAILED,
      entityType: "user",
      entityId: doc.userId,
      ip,
    });
    if (updated.attempts >= OTP_MAX_ATTEMPTS) {
      await OtpModel.updateOne({ _id: doc._id }, { usedAt: now });
      throw TooManyRequestsException({
        message: "Too many wrong codes, please login again",
      });
    }
    throw UnauthorizedException({ message: INVALID_OTP });
  }

  const user = await UserModel.findById(doc.userId).lean();
  if (!user || user.status !== UserStatusEnum.ACTIVE)
    throw ForbiddenException({ message: "This account has been deactivated" });

  if (isBranchScopedRole(user.role)) {
    const owner = await UserModel.findById(user.ownerId)
      .select("status")
      .lean();
    if (!owner || owner.status !== UserStatusEnum.ACTIVE) {
      throw ForbiddenException({
        message: "Pharmacy owner account is currently inactive",
      });
    }

    // Validate Geofencing BEFORE consuming the single-use OTP so location-prompt retries succeed
    try {
      await verifyUserGeofenceAccess({
        user,
        reportedLocation: location ?? null,
        context: "login",
        ip,
        userAgent,
        throwOnDeny: true,
      });
    } catch (geoErr) {
      await recordLoginAttempt({
        userId: user._id,
        ownerId: user.ownerId ?? null,
        email: user.email,
        success: false,
        reason: geoErr.cause?.code || "geofence_blocked",
        ip,
        userAgent,
      });
      throw geoErr;
    }
  }

  const claimed = await OtpModel.findOneAndUpdate(
    { _id: doc._id, usedAt: { $exists: false }, expiresAt: { $gt: now } },
    { usedAt: now },
  );
  if (!claimed) throw UnauthorizedException({ message: INVALID_OTP });

  return createSessionForUser(user, { ip, userAgent });
};

export const resendOtp = async ({ challengeId }, ip) => {
  const doc = await OtpModel.findById(challengeId);
  const now = new Date();
  if (!doc || doc.purpose !== "login" || doc.usedAt)
    throw UnauthorizedException({ message: INVALID_OTP });
  if (doc.resendCount >= OTP_MAX_RESENDS) {
    throw TooManyRequestsException({
      message: "Maximum number of resend requests reached, please login again",
    });
  }
  const wait = Math.ceil(
    (doc.lastSentAt.getTime() + OTP_RESEND_COOLDOWN * 1000 - now.getTime()) /
      1000,
  );
  if (wait > 0)
    throw TooManyRequestsException({
      message: `Please wait ${wait} seconds before requesting a new code`,
    });

  const user = await UserModel.findById(doc.userId).lean();
  if (!user || user.status !== UserStatusEnum.ACTIVE)
    throw ForbiddenException({ message: "This account has been deactivated" });
  const updated = await issueOtp({ user, ip, existing: doc });
  return challengeResponse(user, updated);
};

export const logout = async ({ session, user }, ip) => {
  await SessionModel.updateOne({ _id: session._id }, { revokedAt: new Date() });
  await logActivity({
    userId: user._id,
    ownerId: user.ownerId ?? null,
    action: ActivityActionEnum.LOGOUT,
    entityType: "user",
    entityId: user._id,
    ip,
  });
  return true;
};

export const me = async (user) => {
  let branches = [];
  if (user.role === RoleEnum.OWNER) {
    branches = await PharmacyModel.find({ ownerId: user.ownerId })
      .sort({ name: 1 })
      .lean();
  } else if (isBranchScopedRole(user.role)) {
    const links = await StaffPharmacyModel.find({
      staffId: user._id,
      ownerId: user.ownerId,
    })
      .select("branchId")
      .lean();
    branches = await PharmacyModel.find({
      _id: { $in: links.map((l) => l.branchId) },
      ownerId: user.ownerId,
    })
      .sort({ name: 1 })
      .lean();
  }
  branches = branches.map((b) => sanitizeBranchForRole(b, user.role));

  let subscription = null;
  let pharmacyProfile = null;
  let workspaceVisibility = null;
  if (user.role === RoleEnum.OWNER || isBranchScopedRole(user.role)) {
    const [sub, branding, ownerWs] = await Promise.all([
      getLatestTenantSubscription(user.ownerId),
      resolveTenantBranding(user.ownerId),
      user.role === RoleEnum.OWNER
        ? getOwnerWorkspaceVisibility(user.ownerId)
        : Promise.resolve(null),
    ]);
    if (sub) {
      const f = sub.planSnapshot?.features ?? {};
      const currentPeriodKey = new Date().toISOString().slice(0, 7);
      const samePeriod = sub.quotaPeriodKey === currentPeriodKey;
      subscription = {
        status: sub.effectiveStatus,
        planName: sub.planSnapshot?.name,
        expiresAt: sub.expiresAt,
        graceEndsAt: sub.graceEndsAt,
        features: {
          ocr: f.ocr ?? true,
          whatsapp: isWhatsappEnabled() && (f.whatsapp ?? true),
          multiBranchAnalytics: f.multiBranchAnalytics ?? true,
          inventoryForecasting: f.inventoryForecasting !== false,
          aiPrescriptionScanner: f.aiPrescriptionScanner === true,
          medicineProfitabilityAnalytics:
            f.medicineProfitabilityAnalytics === true,
          aiPharmacyAssistant: f.aiPharmacyAssistant === true,
        },
        monthlyPrescriptionAiQuota:
          sub.planSnapshot?.monthlyPrescriptionAiQuota ?? 150,
        prescriptionAiUsedThisMonth: samePeriod
          ? (sub.prescriptionAiUsedThisMonth ?? 0)
          : 0,
      };
    }
    pharmacyProfile = branding;
    if (ownerWs?.workspaceVisibility) {
      workspaceVisibility = ownerWs.workspaceVisibility;
    }
  }

  return {
    user: publicUser(user),
    redirectTo: redirectForRole(user.role),
    branches: branches.map((b) => ({
      _id: b._id,
      name: b.name,
      address: b.address,
      phone: b.phone,
      status: b.status,
      receiptHeader: b.receiptHeader ?? null,
      receiptFooter: b.receiptFooter ?? null,
    })),
    subscription,
    pharmacyProfile,
    ...(workspaceVisibility ? { workspaceVisibility } : {}),
  };
};

export const updateProfile = async (patch, user, ip) => {
  const doc = await UserModel.findById(user._id);
  if (!doc) throw NotFoundException({ message: "User not found" });

  if (patch.fullName !== undefined) doc.fullName = patch.fullName;
  if (patch.phone !== undefined) doc.phone = patch.phone;
  if (patch.mfaEnabled !== undefined) doc.mfaEnabled = patch.mfaEnabled;
  if (patch.preferences) {
    doc.preferences = {
      ...(doc.preferences?.toObject ? doc.preferences.toObject() : doc.preferences),
      ...patch.preferences,
    };
  }
  await doc.save();
  await logActivity({
    userId: user._id,
    ownerId: user.ownerId ?? null,
    action: ActivityActionEnum.SETTINGS_UPDATED,
    entityType: "user",
    entityId: user._id,
    newValues: patch,
    ip,
  });
  return publicUser(doc);
};

export const changePassword = async (
  { currentPassword, newPassword },
  { user, session },
  ip,
) => {
  const doc = await UserModel.findById(user._id).select("+passwordHash");
  if (!(await compare(currentPassword, doc.passwordHash))) {
    throw BadRequestException({ message: "Current password is incorrect" });
  }
  doc.passwordHash = await hash(newPassword);
  await doc.save();
  await SessionModel.updateMany(
    {
      userId: user._id,
      _id: { $ne: session._id },
      revokedAt: { $exists: false },
    },
    { revokedAt: new Date() },
  );
  await logActivity({
    userId: user._id,
    ownerId: user.ownerId ?? null,
    action: ActivityActionEnum.PASSWORD_CHANGED,
    entityType: "user",
    entityId: user._id,
    ip,
  });
};

export const forgotPassword = async (email, ip) => {
  const user = await UserModel.findOne({ email });
  // Timing-safe anti-enumeration response
  if (!user || user.status !== UserStatusEnum.ACTIVE) {
    await compare("password-reset", DUMMY_HASH).catch(() => {});
    return { challengeId: new mongoose.Types.ObjectId().toString() };
  }

  const otp = await issueOtp({ user, ip, purpose: "password_reset" });
  await logActivity({
    userId: user._id,
    ownerId: user.ownerId ?? null,
    action: ActivityActionEnum.PASSWORD_RESET,
    entityType: "user",
    entityId: user._id,
    reason: "password reset requested",
    ip,
  });
  return { challengeId: otp._id.toString() };
};

export const verifyPasswordResetOtp = async ({ challengeId, otp }) => {
  const doc = await OtpModel.findById(challengeId);
  const now = new Date();
  if (
    !doc ||
    doc.purpose !== "password_reset" ||
    doc.usedAt ||
    doc.expiresAt <= now
  )
    throw UnauthorizedException({ message: INVALID_OTP });
  if (doc.attempts >= OTP_MAX_ATTEMPTS) {
    await OtpModel.updateOne({ _id: doc._id }, { usedAt: now });
    throw TooManyRequestsException({
      message: "Too many wrong codes, please request a new reset",
    });
  }

  if (!(await compare(otp, doc.codeHash))) {
    const updated = await OtpModel.findOneAndUpdate(
      {
        _id: doc._id,
        purpose: "password_reset",
        usedAt: { $exists: false },
        expiresAt: { $gt: now },
        attempts: { $lt: OTP_MAX_ATTEMPTS },
      },
      { $inc: { attempts: 1 } },
      { new: true },
    );
    if (updated && updated.attempts >= OTP_MAX_ATTEMPTS) {
      await OtpModel.updateOne({ _id: doc._id }, { usedAt: now });
      throw TooManyRequestsException({
        message: "Too many wrong codes, please request a new reset",
      });
    }
    throw UnauthorizedException({ message: INVALID_OTP });
  }

  const resetToken = randomToken(32);
  const claimed = await OtpModel.findOneAndUpdate(
    {
      _id: doc._id,
      purpose: "password_reset",
      usedAt: { $exists: false },
      expiresAt: { $gt: now },
      attempts: { $lt: OTP_MAX_ATTEMPTS },
    },
    {
      usedAt: now,
      resetTokenHash: hashResetToken(resetToken),
      resetAt: now,
    },
  );
  if (!claimed) throw UnauthorizedException({ message: INVALID_OTP });

  return {
    challengeId: doc._id,
    resetToken,
    expiresInSeconds: Math.max(0, Math.ceil((doc.expiresAt - now) / 1000)),
  };
};

export const resendPasswordResetOtp = async (challengeId, ip) => {
  const doc = await OtpModel.findById(challengeId);
  const now = new Date();
  if (
    !doc ||
    doc.purpose !== "password_reset" ||
    doc.usedAt ||
    doc.expiresAt <= now
  )
    throw UnauthorizedException({ message: INVALID_OTP });
  if (doc.resendCount >= OTP_MAX_RESENDS) {
    throw TooManyRequestsException({
      message: "Maximum number of resend requests reached",
    });
  }
  const wait = Math.ceil(
    (doc.lastSentAt.getTime() + OTP_RESEND_COOLDOWN * 1000 - now.getTime()) /
      1000,
  );
  if (wait > 0)
    throw TooManyRequestsException({
      message: `Please wait ${wait} seconds before requesting a new code`,
    });

  const user = await UserModel.findById(doc.userId).lean();
  if (!user || user.status !== UserStatusEnum.ACTIVE)
    throw ForbiddenException({ message: "This account has been deactivated" });
  const updated = await issueOtp({
    user,
    ip,
    existing: doc,
    purpose: "password_reset",
  });
  return challengeResponse(user, updated);
};

export const resetPassword = async (
  { challengeId, resetToken, newPassword },
  ip,
) => {
  const doc = await OtpModel.findOne({
    _id: challengeId,
    purpose: "password_reset",
  });
  if (
    !doc ||
    !doc.resetTokenHash ||
    !matchesTokenHash(doc.resetTokenHash, resetToken) ||
    !doc.resetAt ||
    doc.expiresAt <= new Date() ||
    !doc.usedAt
  )
    throw UnauthorizedException({
      message: "Invalid or expired password reset request",
    });

  const resetTokenHash = hashResetToken(resetToken);
  await mongoose.connection.transaction(async (session) => {
    const now = new Date();
    const claimed = await OtpModel.findOneAndUpdate(
      {
        _id: doc._id,
        purpose: "password_reset",
        resetTokenHash,
        resetAt: { $exists: true },
        usedAt: { $exists: true },
        expiresAt: { $gt: now },
      },
      { $unset: { resetAt: 1, resetTokenHash: 1 }, usedAt: now },
      { session },
    );
    if (!claimed)
      throw UnauthorizedException({
        message: "Invalid or expired password reset request",
      });

    const user = await UserModel.findOne({
      _id: doc.userId,
      status: UserStatusEnum.ACTIVE,
    }).session(session);
    if (!user)
      throw ForbiddenException({ message: "This account has been deactivated" });
    user.passwordHash = await hash(newPassword);
    user.failedLoginAttempts = 0;
    user.lockedUntil = undefined;
    await user.save({ session });
    await SessionModel.updateMany(
      { userId: user._id, revokedAt: { $exists: false } },
      { revokedAt: now },
      { session },
    );
    await logActivity({
      userId: user._id,
      ownerId: user.ownerId ?? null,
      action: ActivityActionEnum.PASSWORD_RESET,
      entityType: "user",
      entityId: user._id,
      reason: "password reset completed",
      ip,
      session,
    });
  });
  return true;
};

export const listMySessions = async (userId, currentSessionId) => {
  const rows = await SessionModel.find({
    userId,
    revokedAt: { $exists: false },
    expiresAt: { $gt: new Date() },
  })
    .sort({ lastActivityAt: -1 })
    .select("-sessionTokenHash -__v")
    .lean();
  return rows.map((s) => ({
    ...s,
    isCurrent: String(s._id) === String(currentSessionId),
  }));
};

export const revokeMySession = async (userId, sessionId) => {
  const doc = await SessionModel.findOneAndUpdate(
    { _id: sessionId, userId, revokedAt: { $exists: false } },
    { revokedAt: new Date() },
    { new: true },
  ).lean();
  if (!doc) throw NotFoundException({ message: "Session not found" });
  return true;
};

export const listMyLoginHistory = async (userId, query) => {
  const p = parsePagination(query, {
    sortable: ["createdAt"],
    defaultSort: "createdAt:desc",
  });
  const filter = { userId };
  const [data, total] = await Promise.all([
    LoginHistoryModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .lean(),
    LoginHistoryModel.countDocuments(filter),
  ]);
  return { count: data.length, data, meta: buildMeta({ ...p, total }) };
};
