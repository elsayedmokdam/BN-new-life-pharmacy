import {
  RoleEnum,
  SubscriptionStatusEnum,
} from "../common/enum/index.js";
import { ForbiddenException } from "../common/exceptions/index.js";
import { SubscriptionModel } from "../DB/models/index.js";

/**
 * Paid opt-in package features that MUST NEVER be implicitly granted to tenants
 * without an active subscription or without explicit `true` entitlement in `planSnapshot.features`.
 */
export const OPT_IN_PAID_FEATURES = new Set([
  "aiPrescriptionScanner",
  "medicineProfitabilityAnalytics",
  "aiPharmacyAssistant",
]);

/**
 * Features with safe backward-compatible defaults (`true`) on legacy subscriptions/plans
 * where the boolean key did not exist yet; explicit `false` strictly disables access.
 */
export const LEGACY_DEFAULT_ENABLED_FEATURES = new Set([
  "ocr",
  "whatsapp",
  "multiBranchAnalytics",
  "inventoryForecasting",
]);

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
 * Pure, consistent subscription entitlement evaluator (Layer 1 — Tenant Level).
 *
 * Grace-period & status rules (matched identically by frontend `useSubscriptionFeature`):
 * - `super_admin`: bypasses tenant subscription guard.
 * - No subscription (`!sub`):
 *   - Paid opt-in features (`aiPrescriptionScanner`, `medicineProfitabilityAnalytics`): ALWAYS blocked (`403`).
 *   - Legacy features / non-feature routes: preserves existing behavior (Owner allowed; Staff writes blocked).
 * - `suspended`: blocked completely for both read & write (`403`).
 * - `expired`: read-only mode — write operations blocked (`403`), read operations allowed only if feature is included.
 * - `active` & `grace_period`: full access (read + write) if feature is included.
 */
export const evaluateSubscriptionFeatureAccess = ({
  subscription,
  feature = null,
  write = false,
  role = RoleEnum.OWNER,
} = {}) => {
  if (role === RoleEnum.SUPER_ADMIN) {
    return { allowed: true };
  }

  const isOptInPaidFeature = Boolean(
    feature && OPT_IN_PAID_FEATURES.has(feature),
  );

  if (!subscription) {
    if (isOptInPaidFeature) {
      return {
        allowed: false,
        code: "FEATURE_NOT_IN_PLAN",
        message: `Feature '${feature}' requires an active subscription plan that includes it`,
      };
    }
    if (write && role !== RoleEnum.OWNER) {
      return {
        allowed: false,
        code: "NO_ACTIVE_SUBSCRIPTION",
        message:
          "No active subscription found. Contact platform administration to activate your subscription.",
      };
    }
    return { allowed: true };
  }

  const effectiveStatus =
    subscription.effectiveStatus ?? resolveEffectiveStatus(subscription);

  if (effectiveStatus === SubscriptionStatusEnum.SUSPENDED) {
    return {
      allowed: false,
      code: "SUBSCRIPTION_SUSPENDED",
      message: "Your subscription has been suspended. Contact support.",
    };
  }

  if (write && effectiveStatus === SubscriptionStatusEnum.EXPIRED) {
    return {
      allowed: false,
      code: "SUBSCRIPTION_EXPIRED",
      message:
        "Your subscription has expired. Account is in read-only mode until renewed in cash.",
    };
  }

  if (feature) {
    const rawFlag = subscription.planSnapshot?.features?.[feature];
    const enabled = LEGACY_DEFAULT_ENABLED_FEATURES.has(feature)
      ? rawFlag !== false
      : rawFlag === true;
    if (!enabled) {
      return {
        allowed: false,
        code: "FEATURE_NOT_IN_PLAN",
        message: `Feature '${feature}' is not included in your current subscription plan`,
      };
    }
  }

  return { allowed: true, effectiveStatus };
};

/**
 * Enforces subscription status and tenant-level feature flags (Layer 1).
 * Employee permissions (Layer 2) are enforced independently via `requirePermission`.
 */
export const subscriptionGuardMiddleware =
  ({ feature, write = false } = {}) =>
  async (req, res, next) => {
    if (!req.user || req.user.role === RoleEnum.SUPER_ADMIN) return next();

    const sub = await getLatestTenantSubscription(req.user.ownerId);
    req.subscription = sub;

    const decision = evaluateSubscriptionFeatureAccess({
      subscription: sub,
      feature,
      write,
      role: req.user.role,
    });

    if (!decision.allowed) {
      throw ForbiddenException({
        message: decision.message,
        issues: {
          code: decision.code,
          ...(feature ? { feature } : {}),
        },
      });
    }

    next();
  };
