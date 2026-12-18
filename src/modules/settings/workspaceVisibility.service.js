import { isWhatsappEnabled } from "../../config.js";
import { ActivityActionEnum, RoleEnum } from "../../common/enum/index.js";
import { BadRequestException } from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { SettingModel } from "../../DB/models/index.js";
import {
  evaluateSubscriptionFeatureAccess,
  getLatestTenantSubscription,
} from "../../middleware/subscription.middleware.js";
import { getTenantSettings } from "./settings.service.js";

/**
 * Essential navigation items that can NEVER be hidden so the pharmacy owner
 * never loses access to core navigation, settings, subscription, or security.
 */
export const ESSENTIAL_NAV_KEYS = new Set([
  "dashboard",
  "settings",
  "mySubscription",
  "notifications",
  "profile",
]);

export const WORKSPACE_NAV_CATALOG = [
  { key: "pos", category: "sales", requiredFeature: null },
  { key: "sales", category: "sales", requiredFeature: null },
  { key: "pendingDeliveries", category: "sales", requiredFeature: null },
  { key: "customers", category: "sales", requiredFeature: null },
  { key: "deliveryPersonnel", category: "sales", requiredFeature: null },
  { key: "inventory", category: "inventory", requiredFeature: null },
  { key: "availability", category: "inventory", requiredFeature: null },
  { key: "transfers", category: "inventory", requiredFeature: null },
  { key: "medicines", category: "inventory", requiredFeature: null },
  { key: "purchases", category: "purchases", requiredFeature: null },
  { key: "suppliers", category: "purchases", requiredFeature: null },
  { key: "shifts", category: "operations", requiredFeature: null },
  { key: "dailyClosing", category: "operations", requiredFeature: null },
  { key: "expenses", category: "operations", requiredFeature: null },
  { key: "reports", category: "analytics", requiredFeature: null },
  {
    key: "aiAssistant",
    category: "analytics",
    requiredFeature: "aiPharmacyAssistant",
  },
  { key: "branches", category: "management", requiredFeature: null },
  { key: "staff", category: "management", requiredFeature: null },
  { key: "whatsappIntegration", category: "management", requiredFeature: null },
  { key: "auditLogs", category: "management", requiredFeature: null },
  { key: "platformServices", category: "services", requiredFeature: null },
  { key: "myServiceRequests", category: "services", requiredFeature: null },
  { key: "ownersMarketplace", category: "services", requiredFeature: null },
  { key: "helpSupport", category: "support", requiredFeature: null },
];

export const WORKSPACE_DASHBOARD_WIDGET_CATALOG = [
  { key: "kpis", category: "dashboard", requiredFeature: null },
  { key: "charts", category: "dashboard", requiredFeature: null },
  { key: "topSelling", category: "dashboard", requiredFeature: null },
  { key: "lowStockExpiry", category: "dashboard", requiredFeature: null },
  { key: "recentDiscrepancies", category: "dashboard", requiredFeature: null },
  {
    key: "predictiveAlerts",
    category: "dashboard",
    requiredFeature: "inventoryForecasting",
  },
  {
    key: "profitableMedicines",
    category: "dashboard",
    requiredFeature: "medicineProfitabilityAnalytics",
  },
  { key: "platformServices", category: "dashboard", requiredFeature: null },
  { key: "onboarding", category: "dashboard", requiredFeature: null },
  { key: "platformContact", category: "dashboard", requiredFeature: null },
];

const ALL_NAV_KEYS = new Set(WORKSPACE_NAV_CATALOG.map((item) => item.key));
const ALL_WIDGET_KEYS = new Set(
  WORKSPACE_DASHBOARD_WIDGET_CATALOG.map((item) => item.key),
);

const isItemAllowedBySubscription = (item, subscription, role) => {
  if (!item.requiredFeature) return true;
  const decision = evaluateSubscriptionFeatureAccess({
    subscription,
    feature: item.requiredFeature,
    write: false,
    role,
  });
  return decision.allowed;
};

/**
 * Filters the customizable workspace sections by the tenant's active subscription
 * entitlements so subscription-ineligible sections never appear as options.
 */
export const buildEligibleWorkspaceCatalog = (
  subscription,
  role = RoleEnum.OWNER,
) => {
  const navSections = WORKSPACE_NAV_CATALOG.filter((item) => {
    if (item.key === "whatsappIntegration" && !isWhatsappEnabled()) {
      return false;
    }
    return isItemAllowedBySubscription(item, subscription, role);
  });
  const dashboardWidgets = WORKSPACE_DASHBOARD_WIDGET_CATALOG.filter((item) =>
    isItemAllowedBySubscription(item, subscription, role),
  );
  return {
    essentialNavKeys: [...ESSENTIAL_NAV_KEYS],
    navSections,
    dashboardWidgets,
  };
};

export const normalizeStoredWorkspaceVisibility = (raw = {}) => ({
  hiddenNavSections: Array.isArray(raw?.hiddenNavSections)
    ? [...new Set(raw.hiddenNavSections.filter((k) => ALL_NAV_KEYS.has(k)))]
    : [],
  hiddenDashboardWidgets: Array.isArray(raw?.hiddenDashboardWidgets)
    ? [
        ...new Set(
          raw.hiddenDashboardWidgets.filter((k) => ALL_WIDGET_KEYS.has(k)),
        ),
      ]
    : [],
  navOrder: Array.isArray(raw?.navOrder)
    ? [...new Set(raw.navOrder.filter((k) => ALL_NAV_KEYS.has(k)))]
    : [],
  updatedAt: raw?.updatedAt ?? null,
});

export const validateAndSanitizeWorkspacePatch = (
  input = {},
  { subscription, role = RoleEnum.OWNER } = {},
) => {
  const catalog = buildEligibleWorkspaceCatalog(subscription, role);
  const eligibleNavSet = new Set(catalog.navSections.map((i) => i.key));
  const eligibleWidgetSet = new Set(catalog.dashboardWidgets.map((i) => i.key));

  const patch = {};

  if (input.hiddenNavSections !== undefined) {
    const requested = [...new Set(input.hiddenNavSections)];
    for (const key of requested) {
      if (ESSENTIAL_NAV_KEYS.has(key)) {
        throw BadRequestException({
          message: `Essential section '${key}' cannot be hidden`,
        });
      }
      if (!ALL_NAV_KEYS.has(key)) {
        throw BadRequestException({
          message: `Unknown workspace navigation section '${key}'`,
        });
      }
      if (!eligibleNavSet.has(key)) {
        throw BadRequestException({
          message: `Section '${key}' is not available under your current subscription plan`,
        });
      }
    }
    patch.hiddenNavSections = requested;
  }

  if (input.hiddenDashboardWidgets !== undefined) {
    const requested = [...new Set(input.hiddenDashboardWidgets)];
    for (const key of requested) {
      if (!ALL_WIDGET_KEYS.has(key)) {
        throw BadRequestException({
          message: `Unknown dashboard widget '${key}'`,
        });
      }
      if (!eligibleWidgetSet.has(key)) {
        throw BadRequestException({
          message: `Widget '${key}' is not available under your current subscription plan`,
        });
      }
    }
    patch.hiddenDashboardWidgets = requested;
  }

  if (input.navOrder !== undefined) {
    const requested = [...new Set(input.navOrder)].filter((k) =>
      eligibleNavSet.has(k),
    );
    patch.navOrder = requested;
  }

  return patch;
};

export const getOwnerWorkspaceVisibility = async (ownerId) => {
  const [settings, subscription] = await Promise.all([
    getTenantSettings(ownerId),
    getLatestTenantSubscription(ownerId),
  ]);
  const catalog = buildEligibleWorkspaceCatalog(subscription, RoleEnum.OWNER);
  const stored = normalizeStoredWorkspaceVisibility(
    settings?.workspaceVisibility,
  );
  const eligibleNavSet = new Set(catalog.navSections.map((i) => i.key));
  const eligibleWidgetSet = new Set(catalog.dashboardWidgets.map((i) => i.key));

  return {
    workspaceVisibility: {
      hiddenNavSections: stored.hiddenNavSections.filter((k) =>
        eligibleNavSet.has(k),
      ),
      hiddenDashboardWidgets: stored.hiddenDashboardWidgets.filter((k) =>
        eligibleWidgetSet.has(k),
      ),
      navOrder: stored.navOrder.filter((k) => eligibleNavSet.has(k)),
      updatedAt: stored.updatedAt,
    },
    catalog,
  };
};

export const updateOwnerWorkspaceVisibility = async (
  ownerId,
  input,
  actor,
  ip,
) => {
  const [before, subscription] = await Promise.all([
    getTenantSettings(ownerId),
    getLatestTenantSubscription(ownerId),
  ]);

  const sanitized = validateAndSanitizeWorkspacePatch(input, {
    subscription,
    role: actor.role,
  });

  const current = normalizeStoredWorkspaceVisibility(
    before?.workspaceVisibility,
  );
  const nextVisibility = {
    hiddenNavSections:
      sanitized.hiddenNavSections ?? current.hiddenNavSections,
    hiddenDashboardWidgets:
      sanitized.hiddenDashboardWidgets ?? current.hiddenDashboardWidgets,
    navOrder: sanitized.navOrder ?? current.navOrder,
    updatedAt: new Date(),
  };

  await SettingModel.findOneAndUpdate(
    { scope: "tenant", ownerId },
    {
      $set: {
        workspaceVisibility: nextVisibility,
        updatedBy: actor._id,
      },
    },
    { new: true },
  );

  await logActivity({
    userId: actor._id,
    ownerId,
    action: ActivityActionEnum.WORKSPACE_VISIBILITY_UPDATED,
    entityType: "workspace_visibility",
    oldValues: current,
    newValues: nextVisibility,
    ip,
  });

  return getOwnerWorkspaceVisibility(ownerId);
};

export const resetOwnerWorkspaceVisibility = async (ownerId, actor, ip) => {
  const before = await getTenantSettings(ownerId);
  const current = normalizeStoredWorkspaceVisibility(
    before?.workspaceVisibility,
  );
  const resetValue = {
    hiddenNavSections: [],
    hiddenDashboardWidgets: [],
    navOrder: [],
    updatedAt: new Date(),
  };

  await SettingModel.findOneAndUpdate(
    { scope: "tenant", ownerId },
    {
      $set: {
        workspaceVisibility: resetValue,
        updatedBy: actor._id,
      },
    },
    { new: true },
  );

  await logActivity({
    userId: actor._id,
    ownerId,
    action: ActivityActionEnum.WORKSPACE_VISIBILITY_UPDATED,
    entityType: "workspace_visibility",
    oldValues: current,
    newValues: resetValue,
    reason: "Reset workspace visibility to defaults",
    ip,
  });

  return getOwnerWorkspaceVisibility(ownerId);
};
