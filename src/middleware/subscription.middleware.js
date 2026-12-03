import {
  RoleEnum,
  SubscriptionStatusEnum,
} from "../common/enum/index.js";
import { ForbiddenException } from "../common/exceptions/index.js";
import { SubscriptionModel } from "../DB/models/index.js";

/** Resolves effective subscription status using current clock + grace period (UD-17). */
export const resolveEffectiveStatus = (sub, now = new Date()) => {
  if (!sub) return null;
  if (sub.status === SubscriptionStatusEnum.SUSPENDED) {
    return SubscriptionStatusEnum.SUSPENDED;
  }
  if (now <= new Date(sub.expiresAt)) {
    return SubscriptionStatusEnum.ACTIVE;
  }
  if (sub.graceEndsAt && now <= new Date(sub.graceEndsAt)) {
    return SubscriptionStatusEnum.GRACE_PERIOD;
  }
  return SubscriptionStatusEnum.EXPIRED;
};

export const getLatestTenantSubscription = async (ownerId) => {
  const sub = await SubscriptionModel.findOne({ ownerId })
    .sort({ createdAt: -1 })
    .lean();
  if (!sub) return null;
  const effectiveStatus = resolveEffectiveStatus(sub);
  return { ...sub, effectiveStatus };
};

/**
 * Enforces subscription status and feature flags for tenant operations.
 * - No subscription: owners can operate without plan feature or quota enforcement.
 * - Suspended: blocked completely (403).
 * - Expired (past grace period): read-only mode (write operations return 403).
 * - Grace period: allowed with warning banner until graceEndsAt.
 */
export const subscriptionGuardMiddleware =
  ({ feature, write = false } = {}) =>
  async (req, res, next) => {
    if (!req.user || req.user.role === RoleEnum.SUPER_ADMIN) return next();

    const sub = await getLatestTenantSubscription(req.user.ownerId);
    req.subscription = sub;

    if (!sub) {
      if (write && req.user.role !== RoleEnum.OWNER) {
        throw ForbiddenException({
          message:
            "No active subscription found. Contact platform administration to activate your subscription.",
        });
      }
      return next();
    }

    if (sub.effectiveStatus === SubscriptionStatusEnum.SUSPENDED) {
      throw ForbiddenException({
        message: "Your subscription has been suspended. Contact support.",
      });
    }

    if (
      write &&
      sub.effectiveStatus === SubscriptionStatusEnum.EXPIRED
    ) {
      throw ForbiddenException({
        message:
          "Your subscription has expired. Account is in read-only mode until renewed in cash.",
      });
    }

    if (feature && !sub.planSnapshot?.features?.[feature]) {
      throw ForbiddenException({
        message: `Feature '${feature}' is not included in your current subscription plan`,
      });
    }

    next();
  };
