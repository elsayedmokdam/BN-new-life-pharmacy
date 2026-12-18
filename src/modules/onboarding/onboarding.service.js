import {
  RoleEnum,
  BRANCH_SCOPED_ROLES,
} from "../../common/enum/index.js";
import {
  MedicineModel,
  PharmacyModel,
  PharmacyStockModel,
  PurchaseInvoiceModel,
  SalesInvoiceModel,
  SettingModel,
  SupplierModel,
  UserModel,
} from "../../DB/models/index.js";
import { getTenantSettings } from "../settings/settings.service.js";

export const ONBOARDING_STEP_KEYS = [
  "pharmacy_profile",
  "branch_setup",
  "staff_permissions",
  "suppliers",
  "medicines",
  "opening_inventory",
  "first_purchase",
  "first_sale",
];

export const buildOnboardingChecklist = (counts, onboardingPrefs = {}) => {
  const skipped = new Set(onboardingPrefs?.skippedSteps || []);
  const steps = [
    {
      key: "pharmacy_profile",
      completed: Boolean(counts.hasProfileDetails),
      skipped: skipped.has("pharmacy_profile"),
      href: "/owner/settings",
    },
    {
      key: "branch_setup",
      completed: counts.branchCount > 0,
      skipped: skipped.has("branch_setup"),
      href: "/owner/branches",
    },
    {
      key: "staff_permissions",
      completed: counts.staffCount > 0,
      skipped: skipped.has("staff_permissions"),
      href: "/owner/staff",
    },
    {
      key: "suppliers",
      completed: counts.supplierCount > 0,
      skipped: skipped.has("suppliers"),
      href: "/owner/suppliers",
    },
    {
      key: "medicines",
      completed: counts.medicineCount > 0 || counts.stockCount > 0,
      skipped: skipped.has("medicines"),
      href: "/owner/medicines",
    },
    {
      key: "opening_inventory",
      completed: counts.stockCount > 0,
      skipped: skipped.has("opening_inventory"),
      href: "/owner/inventory",
    },
    {
      key: "first_purchase",
      completed: counts.purchaseCount > 0,
      skipped: skipped.has("first_purchase"),
      href: "/owner/purchases",
    },
    {
      key: "first_sale",
      completed: counts.saleCount > 0,
      skipped: skipped.has("first_sale"),
      href: "/owner/pos",
    },
  ];

  const completedCount = steps.filter((s) => s.completed || s.skipped).length;
  const actualCompletedCount = steps.filter((s) => s.completed).length;
  const totalCount = steps.length;
  const percentComplete = Math.round((completedCount / totalCount) * 100);

  return {
    steps,
    completedCount,
    actualCompletedCount,
    totalCount,
    percentComplete,
    isCompleted: completedCount >= totalCount,
    welcomeSeenAt: onboardingPrefs?.welcomeSeenAt ?? null,
    dismissedAt: onboardingPrefs?.dismissedAt ?? null,
    completedAt: onboardingPrefs?.completedAt ?? null,
  };
};

export const getOwnerOnboardingStatus = async (ownerId) => {
  const [
    settings,
    branchCount,
    staffCount,
    supplierCount,
    medicineCount,
    stockCount,
    purchaseCount,
    saleCount,
  ] = await Promise.all([
    getTenantSettings(ownerId),
    PharmacyModel.countDocuments({ ownerId }),
    UserModel.countDocuments({ ownerId, role: { $in: BRANCH_SCOPED_ROLES } }),
    SupplierModel.countDocuments({ ownerId }),
    MedicineModel.countDocuments({ ownerId }),
    PharmacyStockModel.countDocuments({ ownerId, quantityOnHand: { $gt: 0 } }),
    PurchaseInvoiceModel.countDocuments({ ownerId }),
    SalesInvoiceModel.countDocuments({ ownerId }),
  ]);

  const hasProfileDetails = Boolean(
    settings?.businessPhone ||
      settings?.businessAddress ||
      settings?.logoFileId ||
      (settings?.businessName && settings.businessName !== "Newlife Pharmacy"),
  );

  const result = buildOnboardingChecklist(
    {
      hasProfileDetails,
      branchCount,
      staffCount,
      supplierCount,
      medicineCount,
      stockCount,
      purchaseCount,
      saleCount,
    },
    settings?.onboarding || {},
  );

  if (result.isCompleted && !settings?.onboarding?.completedAt) {
    const now = new Date();
    await SettingModel.updateOne(
      { scope: "tenant", ownerId },
      { $set: { "onboarding.completedAt": now } },
    ).catch(() => {});
    result.completedAt = now;
  }

  return result;
};

export const updateOwnerOnboardingPreferences = async (ownerId, patch) => {
  await getTenantSettings(ownerId);
  const update = { $set: {} };

  if (patch.welcomeSeen === true) {
    update.$set["onboarding.welcomeSeenAt"] = new Date();
  }
  if (patch.dismiss === true) {
    update.$set["onboarding.dismissedAt"] = new Date();
  }
  if (patch.resume === true) {
    update.$set["onboarding.dismissedAt"] = null;
  }
  if (patch.skipStep && ONBOARDING_STEP_KEYS.includes(patch.skipStep)) {
    update.$addToSet = { "onboarding.skippedSteps": patch.skipStep };
  }
  if (patch.unskipStep && ONBOARDING_STEP_KEYS.includes(patch.unskipStep)) {
    update.$pull = { "onboarding.skippedSteps": patch.unskipStep };
  }

  if (Object.keys(update.$set).length === 0) {
    delete update.$set;
  }
  if (Object.keys(update).length > 0) {
    await SettingModel.updateOne({ scope: "tenant", ownerId }, update);
  }
  return getOwnerOnboardingStatus(ownerId);
};
