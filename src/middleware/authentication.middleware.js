import { SESSION_IDLE_TIMEOUT_MINUTES } from "../config.js";
import {
  isBranchScopedRole,
  RoleEnum,
  UserStatusEnum,
} from "../common/enum/index.js";
import { resolveEffectivePermissions } from "../common/permissions.catalog.js";
import {
  ForbiddenException,
  UnauthorizedException,
} from "../common/exceptions/index.js";
import { hashSessionToken } from "../common/security/index.js";
import {
  SessionModel,
  StaffPharmacyModel,
  UserModel,
} from "../DB/models/index.js";
import { geofenceMiddleware } from "./geofence.middleware.js";

const EXPIRED = "Session expired, please login again";

export const authenticationMiddleware =
  ({ skipGeofence = false } = {}) =>
  async (req, res, next) => {
  const header = req.headers.authorization ?? "";
  const [scheme, token] = header.split(" ");
  if (scheme !== "Bearer" || !token)
    throw UnauthorizedException({ message: "Unauthorized" });

  const now = new Date();
  const session = await SessionModel.findOne({
    sessionTokenHash: hashSessionToken(token),
    revokedAt: { $exists: false },
    expiresAt: { $gt: now },
  }).lean();
  if (!session) throw UnauthorizedException({ message: EXPIRED });

  if (
    SESSION_IDLE_TIMEOUT_MINUTES > 0 &&
    now - new Date(session.lastActivityAt) >
      SESSION_IDLE_TIMEOUT_MINUTES * 60_000
  ) {
    await SessionModel.updateOne({ _id: session._id }, { revokedAt: now });
    throw UnauthorizedException({ message: EXPIRED });
  }

  const user = await UserModel.findById(session.userId).lean();
  if (!user) throw UnauthorizedException({ message: EXPIRED });
  if (user.status !== UserStatusEnum.ACTIVE) {
    throw ForbiddenException({ message: "This account has been deactivated" });
  }

  // Multi-tenant check: for branch-scoped users (staff / branch_admin), ensure parent owner is active & load assigned branches
  let assignedBranchIds = [];
  if (isBranchScopedRole(user.role)) {
    if (!user.ownerId) {
      throw ForbiddenException({ message: "Staff account has no valid owner" });
    }
    const owner = await UserModel.findById(user.ownerId)
      .select("status")
      .lean();
    if (!owner || owner.status !== UserStatusEnum.ACTIVE) {
      throw ForbiddenException({
        message: "Pharmacy owner account is currently inactive",
      });
    }
    const assignments = await StaffPharmacyModel.find({
      staffId: user._id,
      ownerId: user.ownerId,
    })
      .select("branchId")
      .lean();
    assignedBranchIds = assignments.map((a) => String(a.branchId));
  }

  // Throttle lastActivityAt writes to 1/minute
  if (now - new Date(session.lastActivityAt) > 60_000) {
    SessionModel.updateOne({ _id: session._id }, { lastActivityAt: now }).catch(
      () => {},
    );
  }

  const tenantOwnerId =
    user.role === RoleEnum.OWNER
      ? user._id
      : isBranchScopedRole(user.role)
        ? user.ownerId
        : null;

  req.user = {
    ...user,
    permissions: isBranchScopedRole(user.role)
      ? resolveEffectivePermissions(user.permissions)
      : user.permissions,
    ownerId: tenantOwnerId,
    assignedBranchIds,
    geofenceEnabled:
      typeof user.geofenceEnabled === "boolean" ? user.geofenceEnabled : null,
  };
  req.session = session;

  if (!skipGeofence && isBranchScopedRole(req.user.role)) {
    return geofenceMiddleware({ context: "api" })(req, res, next);
  }
  return next();
};
