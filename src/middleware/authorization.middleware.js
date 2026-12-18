import {
  BranchStatusEnum,
  isBranchScopedRole,
  RoleEnum,
} from "../common/enum/index.js";
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from "../common/exceptions/index.js";
import { PharmacyModel } from "../DB/models/index.js";

export const authorizationMiddleware =
  (...roles) =>
  (req, res, next) => {
    if (!roles.includes(req.user?.role)) {
      throw ForbiddenException({
        message: "You are not allowed to perform this action",
      });
    }
    next();
  };

/** Checks a configurable branch-scoped permission flag; always allows Pharmacy Owner. */
export const requirePermission = (permissionKey) => (req, res, next) => {
  if (req.user?.role === RoleEnum.OWNER) return next();
  if (
    isBranchScopedRole(req.user?.role) &&
    req.user?.permissions?.[permissionKey] === true
  ) {
    return next();
  }
  throw ForbiddenException({
    message: "You do not have permission to perform this action",
  });
};

/** Checks that a branch-scoped user holds at least one listed permission flag; always allows Owner. */
export const requireAnyPermission =
  (...permissionKeys) =>
  (req, res, next) => {
    if (req.user?.role === RoleEnum.OWNER) return next();
    if (
      isBranchScopedRole(req.user?.role) &&
      permissionKeys.some((k) => req.user?.permissions?.[k] === true)
    ) {
      return next();
    }
    throw ForbiddenException({
      message: "You do not have permission to perform this action",
    });
  };

/**
 * Verifies tenant ownership and (for Staff / Branch Admin) active branch assignment.
 * Always derives ownerId from the authenticated user (never trusts client ownerId).
 */
export const assertBranchAccess = async (
  user,
  branchId,
  { requireActive = true, session } = {},
) => {
  if (!branchId) {
    throw BadRequestException({ message: "Branch is required" });
  }
  if (!user?.ownerId) {
    throw ForbiddenException({ message: "Tenant context is required" });
  }
  if (
    isBranchScopedRole(user.role) &&
    !(user.assignedBranchIds ?? []).includes(String(branchId))
  ) {
    throw ForbiddenException({
      message: "You are not assigned to this branch",
    });
  }
  const branch = await PharmacyModel.findOne({
    _id: branchId,
    ownerId: user.ownerId,
  })
    .session(session ?? null)
    .lean();
  if (!branch) {
    throw NotFoundException({ message: "Branch not found" });
  }
  if (requireActive && branch.status !== BranchStatusEnum.ACTIVE) {
    throw BadRequestException({ message: "This branch is inactive" });
  }
  return branch;
};

/** Returns an array of branch ObjectIds visible to the current user (undefined = all owner branches). */
export const allowedBranchFilter = (user, requestedBranchId) => {
  if (requestedBranchId) {
    if (
      isBranchScopedRole(user.role) &&
      !(user.assignedBranchIds ?? []).includes(String(requestedBranchId))
    ) {
      throw ForbiddenException({
        message: "You are not assigned to this branch",
      });
    }
    return requestedBranchId;
  }
  if (isBranchScopedRole(user.role)) {
    return { $in: user.assignedBranchIds ?? [] };
  }
  return undefined;
};
