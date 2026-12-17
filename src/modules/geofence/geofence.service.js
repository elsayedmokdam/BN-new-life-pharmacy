import mongoose from "mongoose";
import {
  GEOFENCE_DEFAULT_RADIUS_METERS,
  GEOFENCE_FUTURE_SKEW_SECONDS,
  GEOFENCE_MAX_ACCURACY_METERS,
  GEOFENCE_MAX_LOCATION_AGE_SECONDS,
  GEOFENCE_MAX_RADIUS_METERS,
  GEOFENCE_MIN_RADIUS_METERS,
} from "../../config.js";
import {
  ActivityActionEnum,
  BranchStatusEnum,
  RoleEnum,
} from "../../common/enum/index.js";
import { ForbiddenException } from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { PharmacyModel, StaffPharmacyModel } from "../../DB/models/index.js";

const EARTH_RADIUS_METERS = 6_371_000;
const OBJECT_ID_RX = /^[0-9a-fA-F]{24}$/;

/** Safely converts a Mongoose Document (or plain object) to a plain JS object without losing prototype getters. */
const toPlainRecord = (doc) =>
  doc && typeof doc.toObject === "function" ? doc.toObject() : doc;

// Throttle successful geofence verification audit logs per user+branch (5 minutes)
const VERIFIED_AUDIT_THROTTLE_MS = 5 * 60_000;
const recentVerifiedAuditMap = new Map();

export const GEOFENCE_ERROR_CODES = Object.freeze({
  LOCATION_REQUIRED: "GEOFENCE_LOCATION_REQUIRED",
  LOCATION_INVALID: "GEOFENCE_LOCATION_INVALID",
  LOCATION_STALE: "GEOFENCE_LOCATION_STALE",
  LOW_ACCURACY: "GEOFENCE_LOW_ACCURACY",
  OUT_OF_RANGE: "GEOFENCE_OUT_OF_RANGE",
  NOT_CONFIGURED: "GEOFENCE_NOT_CONFIGURED",
  NO_ASSIGNED_BRANCH: "GEOFENCE_NO_ASSIGNED_BRANCH",
});

const toRadians = (deg) => (deg * Math.PI) / 180;

/**
 * Computes great-circle distance in meters between two WGS-84 coordinates using Haversine.
 */
export const calculateHaversineDistanceMeters = (lat1, lon1, lat2, lon2) => {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const rLat1 = toRadians(lat1);
  const rLat2 = toRadians(lat2);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rLat1) *
      Math.cos(rLat2) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_METERS * c;
};

export const isValidCoordinatePair = (latitude, longitude) =>
  typeof latitude === "number" &&
  typeof longitude === "number" &&
  Number.isFinite(latitude) &&
  Number.isFinite(longitude) &&
  latitude >= -90 &&
  latitude <= 90 &&
  longitude >= -180 &&
  longitude <= 180;

const parseOptionalFiniteNumber = (val) => {
  if (val === undefined || val === null || val === "") return null;
  const n = typeof val === "number" ? val : Number(String(val).trim());
  return Number.isFinite(n) ? n : NaN;
};

/**
 * Extracts reported user location from request body (`body.location`) or standard headers.
 */
export const extractLocationFromRequest = (req) => {
  const bodyLoc = req?.body?.location;
  if (bodyLoc && typeof bodyLoc === "object") {
    return {
      latitude: parseOptionalFiniteNumber(bodyLoc.latitude),
      longitude: parseOptionalFiniteNumber(bodyLoc.longitude),
      accuracy: parseOptionalFiniteNumber(bodyLoc.accuracy),
      timestamp: parseOptionalFiniteNumber(bodyLoc.timestamp),
    };
  }

  const headers = req?.headers ?? {};
  const latRaw = headers["x-user-latitude"];
  const lngRaw = headers["x-user-longitude"];
  const accRaw = headers["x-user-location-accuracy"];
  const tsRaw = headers["x-user-location-timestamp"];

  if (
    latRaw === undefined &&
    lngRaw === undefined &&
    accRaw === undefined &&
    tsRaw === undefined
  ) {
    return null;
  }

  return {
    latitude: parseOptionalFiniteNumber(latRaw),
    longitude: parseOptionalFiniteNumber(lngRaw),
    accuracy: parseOptionalFiniteNumber(accRaw),
    timestamp: parseOptionalFiniteNumber(tsRaw),
  };
};

/**
 * Extracts an optional target branchId from request params/body/query/header.
 * Caller MUST still verify it against trusted server-side `user.assignedBranchIds`.
 */
export const extractTargetBranchIdFromRequest = (req) => {
  const candidates = [
    req?.params?.branchId,
    req?.body?.branchId,
    req?.body?.fromBranchId,
    req?.query?.branchId,
    req?.headers?.["x-selected-branch-id"],
  ];
  for (const c of candidates) {
    if (typeof c === "string" && OBJECT_ID_RX.test(c.trim())) {
      return c.trim();
    }
  }
  return null;
};

/**
 * Validates coordinates, accuracy threshold, and freshness timestamp of a reported location.
 */
export const validateReportedLocation = (
  rawLocation,
  {
    nowMs = Date.now(),
    maxAgeSeconds = GEOFENCE_MAX_LOCATION_AGE_SECONDS,
    maxAccuracyMeters = GEOFENCE_MAX_ACCURACY_METERS,
    futureSkewSeconds = GEOFENCE_FUTURE_SKEW_SECONDS,
  } = {},
) => {
  if (!rawLocation || typeof rawLocation !== "object") {
    return {
      valid: false,
      code: GEOFENCE_ERROR_CODES.LOCATION_REQUIRED,
      message: "Location access is required to use this application.",
      location: null,
    };
  }

  const latitude = parseOptionalFiniteNumber(rawLocation.latitude);
  const longitude = parseOptionalFiniteNumber(rawLocation.longitude);
  const accuracy = parseOptionalFiniteNumber(rawLocation.accuracy);
  const timestamp = parseOptionalFiniteNumber(rawLocation.timestamp);

  if (latitude === null || longitude === null) {
    return {
      valid: false,
      code: GEOFENCE_ERROR_CODES.LOCATION_REQUIRED,
      message: "Location access is required to use this application.",
      location: null,
    };
  }

  if (!isValidCoordinatePair(latitude, longitude)) {
    return {
      valid: false,
      code: GEOFENCE_ERROR_CODES.LOCATION_INVALID,
      message: "Submitted location coordinates are invalid.",
      location: null,
    };
  }

  if (timestamp === null || !Number.isFinite(timestamp) || timestamp <= 0) {
    return {
      valid: false,
      code: GEOFENCE_ERROR_CODES.LOCATION_STALE,
      message: "Location timestamp is missing or outdated. Please refresh your location.",
      location: null,
    };
  }

  const ageMs = nowMs - timestamp;
  if (ageMs > maxAgeSeconds * 1000 || ageMs < -(futureSkewSeconds * 1000)) {
    return {
      valid: false,
      code: GEOFENCE_ERROR_CODES.LOCATION_STALE,
      message: "Location information is outdated. Please enable location services and try again.",
      location: null,
    };
  }

  if (accuracy === null || !Number.isFinite(accuracy) || accuracy < 0) {
    return {
      valid: false,
      code: GEOFENCE_ERROR_CODES.LOW_ACCURACY,
      message: "Location accuracy could not be verified. Please try again with GPS enabled.",
      location: null,
    };
  }

  if (maxAccuracyMeters > 0 && accuracy > maxAccuracyMeters) {
    return {
      valid: false,
      code: GEOFENCE_ERROR_CODES.LOW_ACCURACY,
      message:
        "Location accuracy is too low to verify your branch location. Please move to an open area or enable precise location.",
      location: null,
    };
  }

  return {
    valid: true,
    code: null,
    message: null,
    location: { latitude, longitude, accuracy, timestamp },
  };
};

/**
 * Pure deterministic Geofencing evaluator (unit-testable with zero DB calls).
 *
 * Access Policy:
 * - RoleEnum.OWNER: Full geographical exemption (always allowed from any location).
 * - RoleEnum.SUPER_ADMIN: Explicit platform-level exemption (no branch assignment).
 * - RoleEnum.STAFF: Enforced against trusted assigned branch(es) whenever geofencing is enabled.
 */
export const evaluateBranchGeofence = ({
  user: rawUser,
  reportedLocation,
  targetBranchId = null,
  branches = [],
  nowMs = Date.now(),
  maxAgeSeconds = GEOFENCE_MAX_LOCATION_AGE_SECONDS,
  maxAccuracyMeters = GEOFENCE_MAX_ACCURACY_METERS,
  futureSkewSeconds = GEOFENCE_FUTURE_SKEW_SECONDS,
}) => {
  const user = toPlainRecord(rawUser);
  if (!user || !user.role) {
    return {
      allowed: false,
      exempt: false,
      geofenceActive: true,
      code: GEOFENCE_ERROR_CODES.LOCATION_REQUIRED,
      message: "Authentication context is required.",
      matchedBranchId: null,
      checkedBranchId: null,
      distanceMeters: null,
      allowedRadius: null,
    };
  }

  // 1. Pharmacy Owner: unrestricted geographical access
  if (user.role === RoleEnum.OWNER) {
    return {
      allowed: true,
      exempt: true,
      geofenceActive: false,
      code: "GEOFENCE_OWNER_EXEMPT",
      message: null,
      matchedBranchId: null,
      checkedBranchId: null,
      distanceMeters: null,
      allowedRadius: null,
    };
  }

  // 2. Super Admin: platform-level administrator (no branch assignment; tenant isolation still enforced separately)
  if (user.role === RoleEnum.SUPER_ADMIN) {
    return {
      allowed: true,
      exempt: true,
      geofenceActive: false,
      code: "GEOFENCE_SUPER_ADMIN_EXEMPT",
      message: null,
      matchedBranchId: null,
      checkedBranchId: null,
      distanceMeters: null,
      allowedRadius: null,
    };
  }

  // 3. Regular Staff (Pharmacists / Staff / Cashiers)
  const ownerIdStr = user.ownerId ? String(user.ownerId) : null;
  const assignedSet = new Set(
    (user.assignedBranchIds ?? []).map((id) => String(id)),
  );

  // Filter strictly to active branches belonging to this tenant and assigned to this staff member
  const eligibleBranches = (branches ?? [])
    .map((b) => toPlainRecord(b))
    .filter(
      (b) =>
        b &&
        b._id &&
        assignedSet.has(String(b._id)) &&
        (!ownerIdStr || !b.ownerId || String(b.ownerId) === ownerIdStr) &&
        (!b.status || b.status === BranchStatusEnum.ACTIVE),
    );

  // If request explicitly targets an assigned branch, evaluate strictly against that branch
  const targetedBranch =
    targetBranchId && assignedSet.has(String(targetBranchId))
      ? eligibleBranches.find((b) => String(b._id) === String(targetBranchId)) ??
        null
      : null;

  const branchesToEvaluate = targetedBranch
    ? [targetedBranch]
    : eligibleBranches;

  const enabledBranches = branchesToEvaluate.filter(
    (b) => b.geofenceEnabled === true,
  );

  // Geofencing disabled on evaluated branch(es) -> allow without requiring location
  if (enabledBranches.length === 0) {
    return {
      allowed: true,
      exempt: false,
      geofenceActive: false,
      code: "GEOFENCE_DISABLED",
      message: null,
      matchedBranchId: targetedBranch ? String(targetedBranch._id) : null,
      checkedBranchId: targetedBranch ? String(targetedBranch._id) : null,
      distanceMeters: null,
      allowedRadius: null,
    };
  }

  // Validate that at least one enabled branch actually has configured coordinates (fail-closed if misconfigured)
  const configuredEnabled = enabledBranches.filter((b) =>
    isValidCoordinatePair(b.location?.latitude, b.location?.longitude),
  );
  if (configuredEnabled.length === 0) {
    return {
      allowed: false,
      exempt: false,
      geofenceActive: true,
      code: GEOFENCE_ERROR_CODES.NOT_CONFIGURED,
      message:
        "Geofencing is enabled for your branch, but the branch location has not been configured yet. Please contact the pharmacy owner.",
      matchedBranchId: null,
      checkedBranchId: String(enabledBranches[0]._id),
      distanceMeters: null,
      allowedRadius: null,
    };
  }

  // Validate submitted user location
  const validation = validateReportedLocation(reportedLocation, {
    nowMs,
    maxAgeSeconds,
    maxAccuracyMeters,
    futureSkewSeconds,
  });
  if (!validation.valid) {
    return {
      allowed: false,
      exempt: false,
      geofenceActive: true,
      code: validation.code,
      message: validation.message,
      matchedBranchId: null,
      checkedBranchId: String(configuredEnabled[0]._id),
      distanceMeters: null,
      allowedRadius: null,
    };
  }

  const { latitude, longitude } = validation.location;
  let nearest = null;

  for (const branch of configuredEnabled) {
    const radius =
      typeof branch.allowedRadius === "number" &&
      Number.isFinite(branch.allowedRadius) &&
      branch.allowedRadius >= GEOFENCE_MIN_RADIUS_METERS
        ? Math.min(branch.allowedRadius, GEOFENCE_MAX_RADIUS_METERS)
        : GEOFENCE_DEFAULT_RADIUS_METERS;

    const distance = calculateHaversineDistanceMeters(
      latitude,
      longitude,
      branch.location.latitude,
      branch.location.longitude,
    );

    if (!nearest || distance < nearest.distanceMeters) {
      nearest = {
        branchId: String(branch._id),
        distanceMeters: distance,
        allowedRadius: radius,
      };
    }

    // Inclusive boundary check: distance <= allowedRadius is allowed
    if (distance <= radius) {
      return {
        allowed: true,
        exempt: false,
        geofenceActive: true,
        code: "GEOFENCE_VERIFIED",
        message: null,
        matchedBranchId: String(branch._id),
        checkedBranchId: String(branch._id),
        distanceMeters: Math.round(distance * 100) / 100,
        allowedRadius: radius,
      };
    }
  }

  return {
    allowed: false,
    exempt: false,
    geofenceActive: true,
    code: GEOFENCE_ERROR_CODES.OUT_OF_RANGE,
    message:
      "You are outside the permitted location of your pharmacy branch. Please move closer to your assigned branch and try again.",
    matchedBranchId: null,
    checkedBranchId: nearest?.branchId ?? String(configuredEnabled[0]._id),
    distanceMeters:
      nearest?.distanceMeters !== undefined
        ? Math.round(nearest.distanceMeters)
        : null,
    allowedRadius: nearest?.allowedRadius ?? null,
  };
};

const roundBucket = (val, step = 10) =>
  typeof val === "number" && Number.isFinite(val)
    ? Math.round(val / step) * step
    : null;

/**
 * Loads trusted assigned branches from MongoDB and enforces Geofencing for `user`.
 * Throws HTTP 403 `ForbiddenException` with structured `code` when `throwOnDeny` is true.
 * Never persists precise user coordinates in audit logs.
 */
export const verifyUserGeofenceAccess = async ({
  user: rawUser,
  reportedLocation = null,
  targetBranchId = null,
  context = "api",
  ip = null,
  userAgent = null,
  throwOnDeny = true,
  branchesOverride = null,
}) => {
  const user = toPlainRecord(rawUser);

  // Fast exit for Owner and Super Admin (zero DB queries!)
  if (user?.role === RoleEnum.OWNER || user?.role === RoleEnum.SUPER_ADMIN) {
    return evaluateBranchGeofence({ user });
  }

  // Ensure assignedBranchIds is loaded from trusted StaffPharmacyModel (e.g. during login before auth middleware)
  let assignedBranchIds = user?.assignedBranchIds ?? rawUser?.assignedBranchIds;
  if (!Array.isArray(assignedBranchIds)) {
    if (user?.ownerId && user?._id) {
      const links = await StaffPharmacyModel.find({
        staffId: user._id,
        ownerId: user.ownerId,
      })
        .select("branchId")
        .lean();
      assignedBranchIds = links.map((l) => String(l.branchId));
    } else {
      assignedBranchIds = [];
    }
  }

  const effectiveUser = {
    ...user,
    _id: user?._id ?? rawUser?._id,
    role: user?.role ?? rawUser?.role,
    ownerId: user?.ownerId ?? rawUser?.ownerId ?? null,
    assignedBranchIds,
  };
  let branches = branchesOverride;

  if (!Array.isArray(branches)) {
    if (
      assignedBranchIds.length === 0 ||
      (process.env.NODE_ENV === "test" &&
        mongoose.connection.readyState !== 1 &&
        PharmacyModel.find === mongoose.Model.find)
    ) {
      branches = [];
    } else {
      branches = await PharmacyModel.find({
        _id: { $in: assignedBranchIds },
        ownerId: user.ownerId,
        status: BranchStatusEnum.ACTIVE,
      })
        .select("_id ownerId status geofenceEnabled allowedRadius location")
        .lean();
    }
  }

  const result = evaluateBranchGeofence({
    user: effectiveUser,
    reportedLocation,
    targetBranchId,
    branches,
  });

  // Audit logging (privacy-preserving: never stores raw user lat/lng)
  if (result.geofenceActive) {
    const branchIdForAudit = result.matchedBranchId || result.checkedBranchId || null;
    const accuracyMeters = parseOptionalFiniteNumber(reportedLocation?.accuracy);
    const metadata = {
      context,
      code: result.code,
      withinRadius: result.allowed,
      distanceBucketMeters: roundBucket(result.distanceMeters, 10),
      allowedRadius: result.allowedRadius,
      accuracyBucketMeters: roundBucket(accuracyMeters, 10),
    };

    if (result.allowed) {
      const throttleKey = `${user._id}:${branchIdForAudit ?? "any"}`;
      const lastLogged = recentVerifiedAuditMap.get(throttleKey) ?? 0;
      const now = Date.now();
      if (context === "login" || now - lastLogged >= VERIFIED_AUDIT_THROTTLE_MS) {
        recentVerifiedAuditMap.set(throttleKey, now);
        if (recentVerifiedAuditMap.size > 1000) {
          recentVerifiedAuditMap.clear();
        }
        await logActivity({
          userId: user._id,
          ownerId: user.ownerId ?? null,
          branchId: branchIdForAudit,
          action: ActivityActionEnum.GEOFENCE_VERIFIED,
          entityType: "branch",
          entityId: branchIdForAudit,
          newValues: metadata,
          ip,
          userAgent,
        });
      }
    } else {
      const isInvalidLoc =
        result.code === GEOFENCE_ERROR_CODES.LOCATION_INVALID ||
        result.code === GEOFENCE_ERROR_CODES.LOCATION_STALE ||
        result.code === GEOFENCE_ERROR_CODES.LOW_ACCURACY ||
        result.code === GEOFENCE_ERROR_CODES.LOCATION_REQUIRED;

      const action =
        context === "login"
          ? ActivityActionEnum.GEOFENCE_LOGIN_BLOCKED
          : isInvalidLoc
            ? ActivityActionEnum.GEOFENCE_LOCATION_INVALID
            : ActivityActionEnum.GEOFENCE_ACCESS_DENIED;

      await logActivity({
        userId: user._id,
        ownerId: user.ownerId ?? null,
        branchId: branchIdForAudit,
        action,
        entityType: "branch",
        entityId: branchIdForAudit,
        newValues: metadata,
        reason: result.code,
        ip,
        userAgent,
      });
    }
  }

  if (!result.allowed && throwOnDeny) {
    throw ForbiddenException({
      message: result.message || "Access denied outside permitted branch location.",
      code: result.code,
      details: {
        geofenceRequired: true,
        code: result.code,
      },
    });
  }

  return result;
};

/**
 * Records client-reported geolocation permission/availability errors to the audit log.
 */
export const logClientGeofenceEvent = async ({
  user,
  eventType,
  reason = null,
  branchId = null,
  ip = null,
  userAgent = null,
}) => {
  if (!user?._id) return;
  const safeBranchId =
    branchId &&
    OBJECT_ID_RX.test(String(branchId)) &&
    (user.role !== RoleEnum.STAFF ||
      (user.assignedBranchIds ?? []).includes(String(branchId)))
      ? branchId
      : null;

  const action =
    eventType === "permission_denied"
      ? ActivityActionEnum.GEOFENCE_PERMISSION_DENIED
      : ActivityActionEnum.GEOFENCE_LOCATION_INVALID;

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId ?? null,
    branchId: safeBranchId,
    action,
    entityType: "branch",
    entityId: safeBranchId,
    newValues: { eventType },
    reason: reason ? String(reason).slice(0, 200) : eventType,
    ip,
    userAgent,
  });
};

/**
 * Sanitizes branch geofencing fields for API responses:
 * - Owners receive full geofencing config (including exact latitude/longitude).
 * - Staff receive only whether geofencing is enabled (never raw branch coordinates).
 */
export const sanitizeBranchForRole = (rawBranch, role) => {
  const branch = toPlainRecord(rawBranch);
  if (!branch || typeof branch !== "object") return branch;
  const geofenceEnabled = Boolean(branch.geofenceEnabled);
  const allowedRadius =
    typeof branch.allowedRadius === "number" && Number.isFinite(branch.allowedRadius)
      ? branch.allowedRadius
      : GEOFENCE_DEFAULT_RADIUS_METERS;

  if (role === RoleEnum.STAFF) {
    const rest = { ...branch };
    delete rest.location;
    return {
      ...rest,
      geofenceEnabled,
    };
  }

  const hasCoords = isValidCoordinatePair(
    branch.location?.latitude,
    branch.location?.longitude,
  );
  return {
    ...branch,
    geofenceEnabled,
    allowedRadius,
    location: hasCoords
      ? {
          latitude: branch.location.latitude,
          longitude: branch.location.longitude,
        }
      : null,
  };
};
