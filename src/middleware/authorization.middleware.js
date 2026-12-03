import { BranchStatusEnum, RoleEnum } from "../common/enum/index.js";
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

/** Checks a configurable staff permission flag; always allows Pharmacist Owner. */
export const requirePermission = (permissionKey) => (req, res, next) => {
  if (req.user?.role === RoleEnum.OWNER) return next();
  if (
    req.user?.role === RoleEnum.STAFF &&
    req.user?.permissions?.[permissionKey] === true
  ) {
    return next();
  }
  throw ForbiddenException({
    message: "You do not have permission to perform this action",
  });
};

/** Checks that staff holds at least one of the listed permission flags; always allows Owner. */
export const requireAnyPermission =
  (...permissionKeys) =>
  (req, res, next) => {
    if (req.user?.role === RoleEnum.OWNER) return next();
    if (
      req.user?.role === RoleEnum.STAFF &&
      permissionKeys.some((k) => req.user?.permissions?.[k] === true)
    ) {
      return next();
    }
    throw ForbiddenException({
      message: "You do not have permission to perform this action",
    });
  };

/**
 * Verifies tenant ownership and (for Staff) active branch assignment.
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
    user.role === RoleEnum.STAFF &&
    !user.assignedBranchIds.includes(String(branchId))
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

/** Returns an array of branch ObjectIds visible to the current user (null = all owner branches). */
export const allowedBranchFilter = (user, requestedBranchId) => {
  if (requestedBranchId) {
    if (
      user.role === RoleEnum.STAFF &&
      !user.assignedBranchIds.includes(String(requestedBranchId))
    ) {
      throw ForbiddenException({
        message: "You are not assigned to this branch",
      });
    }
    return requestedBranchId;
  }
  if (user.role === RoleEnum.STAFF) {
    return { $in: user.assignedBranchIds };
  }
  return undefined;
};
