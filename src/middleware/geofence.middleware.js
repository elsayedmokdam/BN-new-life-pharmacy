import {
  extractLocationFromRequest,
  extractTargetBranchIdFromRequest,
  verifyUserGeofenceAccess,
} from "../modules/geofence/geofence.service.js";

/**
 * Reusable Geofencing Authorization Middleware.
 * Must run after `authenticationMiddleware` so `req.user` is trusted server-side data.
 *
 * - Pharmacy Owner & Super Admin: explicitly exempt from branch-level geofencing.
 * - Regular Staff: enforces distance, freshness, and accuracy against assigned branch(es)
 *   whenever geofencing is enabled on the branch.
 */
export const geofenceMiddleware =
  ({ context = "api" } = {}) =>
  async (req, _res, next) => {
    const reportedLocation = extractLocationFromRequest(req);
    const targetBranchId = extractTargetBranchIdFromRequest(req);

    const result = await verifyUserGeofenceAccess({
      user: req.user,
      reportedLocation,
      targetBranchId,
      context,
      ip: req.ip,
      userAgent: req.get?.("user-agent") ?? null,
      throwOnDeny: true,
    });

    req.geofence = result;
    return next();
  };
