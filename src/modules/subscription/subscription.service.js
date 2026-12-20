import {
  ActivityActionEnum,
  NotificationTypeEnum,
  PaymentMethodEnum,
  RoleEnum,
  SubscriptionStatusEnum,
  BRANCH_SCOPED_ROLES,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { runInTransaction } from "../../common/services/db.transaction.js";
import { notifyOwner } from "../../common/services/notification.service.js";
import {
  buildMeta,
  combineDateTime,
  parsePagination,
} from "../../common/utils/index.js";
import {
  FileCategoryEnum,
} from "../../common/enum/index.js";
import { savePrivateFile } from "../../middleware/uploadFiles.middleware.js";
import { resolveEffectiveStatus } from "../../middleware/subscription.middleware.js";
import {
  nextSequence,
  PharmacyModel,
  SubscriptionCashCollectionModel,
  SubscriptionModel,
  SubscriptionPlanModel,
  UserModel,
} from "../../DB/models/index.js";
import mongoose from "mongoose";
import { isWhatsappEnabled } from "../../config.js";
import { getPlatformSettings } from "../settings/settings.service.js";

const buildSnapshot = (plan) => ({
  name: plan.name,
  code: plan.code,
  priceMinor: plan.priceMinor,
  currency: plan.currency,
  durationDays: plan.durationDays,
  maxBranches: plan.maxBranches,
  maxStaff: plan.maxStaff,
  monthlyOcrQuota: plan.monthlyOcrQuota,
  monthlyPrescriptionAiQuota: plan.monthlyPrescriptionAiQuota ?? 150,
  monthlyWhatsappQuota: plan.monthlyWhatsappQuota,
  features: {
    ocr: plan.features?.ocr ?? true,
    whatsapp: plan.features?.whatsapp ?? true,
    multiBranchAnalytics: plan.features?.multiBranchAnalytics ?? true,
    inventoryForecasting: plan.features?.inventoryForecasting !== false,
    aiPrescriptionScanner: Boolean(plan.features?.aiPrescriptionScanner),
    medicineProfitabilityAnalytics: Boolean(
      plan.features?.medicineProfitabilityAnalytics,
    ),
    aiPharmacyAssistant: Boolean(plan.features?.aiPharmacyAssistant),
  },
});

const isValidPublicPlan = (plan) =>
  Boolean(
    plan &&
      plan.status === "active" &&
      plan.isPublic !== false &&
      typeof plan.name === "string" &&
      plan.name.trim().length > 0 &&
      typeof plan.code === "string" &&
      plan.code.trim().length > 0 &&
      Number.isInteger(plan.priceMinor) &&
      plan.priceMinor >= 0 &&
      Number.isInteger(plan.durationDays) &&
      plan.durationDays >= 1 &&
      Number.isInteger(plan.maxBranches) &&
      plan.maxBranches >= 1 &&
      Number.isInteger(plan.maxStaff) &&
      plan.maxStaff >= 1,
  );

/**
 * Strictly sanitized public-facing subscription plan DTO.
 * Never exposes internal admin fields (createdBy, subscriber counts, cash records, internal metadata).
 */
export const serializePublicPlan = (
  plan,
  { whatsappEnabled = isWhatsappEnabled() } = {},
) => {
  const durationDays = plan.durationDays;
  const annualPriceMinor =
    Number.isInteger(plan.annualPriceMinor) && plan.annualPriceMinor > 0
      ? plan.annualPriceMinor
      : null;
  const annualDurationDays =
    Number.isInteger(plan.annualDurationDays) && plan.annualDurationDays >= 1
      ? plan.annualDurationDays
      : 365;

  let annualSavingsMinor = null;
  let annualSavingsPercent = null;
  if (annualPriceMinor !== null && plan.priceMinor > 0 && durationDays > 0) {
    const equivalentAnnualMinor = Math.round(
      (plan.priceMinor / durationDays) * annualDurationDays,
    );
    if (equivalentAnnualMinor > annualPriceMinor) {
      annualSavingsMinor = equivalentAnnualMinor - annualPriceMinor;
      annualSavingsPercent = Math.round(
        (annualSavingsMinor / equivalentAnnualMinor) * 100,
      );
    }
  }

  return {
    _id: String(plan._id),
    code: plan.code,
    name: plan.name,
    nameAr: plan.nameAr || null,
    description: plan.description || null,
    descriptionAr: plan.descriptionAr || null,
    targetCustomer: plan.targetCustomer || null,
    targetCustomerAr: plan.targetCustomerAr || null,
    priceMinor: plan.priceMinor,
    annualPriceMinor,
    annualDurationDays: annualPriceMinor !== null ? annualDurationDays : null,
    annualSavingsMinor,
    annualSavingsPercent,
    setupFeeMinor:
      Number.isInteger(plan.setupFeeMinor) && plan.setupFeeMinor > 0
        ? plan.setupFeeMinor
        : 0,
    currency: plan.currency || "EGP",
    durationDays,
    maxBranches: plan.maxBranches,
    maxStaff: plan.maxStaff,
    monthlyOcrQuota: Number.isInteger(plan.monthlyOcrQuota)
      ? plan.monthlyOcrQuota
      : 0,
    monthlyPrescriptionAiQuota: Number.isInteger(
      plan.monthlyPrescriptionAiQuota,
    )
      ? plan.monthlyPrescriptionAiQuota
      : 150,
    ...(whatsappEnabled
      ? {
          monthlyWhatsappQuota: Number.isInteger(plan.monthlyWhatsappQuota)
            ? plan.monthlyWhatsappQuota
            : 0,
        }
      : {}),
    features: {
      ocr: plan.features?.ocr !== false,
      ...(whatsappEnabled
        ? { whatsapp: plan.features?.whatsapp !== false }
        : {}),
      multiBranchAnalytics: plan.features?.multiBranchAnalytics !== false,
      inventoryForecasting: plan.features?.inventoryForecasting !== false,
      aiPrescriptionScanner: plan.features?.aiPrescriptionScanner === true,
      medicineProfitabilityAnalytics:
        plan.features?.medicineProfitabilityAnalytics === true,
      aiPharmacyAssistant: plan.features?.aiPharmacyAssistant === true,
    },
    displayOrder: Number.isInteger(plan.displayOrder) ? plan.displayOrder : 0,
    isRecommended: plan.isRecommended === true,
    supportLevel: plan.supportLevel || "standard",
    highlights: Array.isArray(plan.highlights)
      ? plan.highlights.filter(Boolean)
      : [],
    highlightsAr: Array.isArray(plan.highlightsAr)
      ? plan.highlightsAr.filter(Boolean)
      : [],
    limitations: Array.isArray(plan.limitations)
      ? plan.limitations.filter(Boolean)
      : [],
    limitationsAr: Array.isArray(plan.limitationsAr)
      ? plan.limitationsAr.filter(Boolean)
      : [],
  };
};

const buildPublicPolicyMeta = async () => {
  const platformSettings = await getPlatformSettings().catch(() => null);
  return {
    subscriptionGraceDays: platformSettings?.subscriptionGraceDays ?? 7,
    currency: platformSettings?.currency || "EGP",
    paymentMode: "manual_cash_activation",
    quotaResetPolicy: "calendar_month_no_rollover",
    expiredAccountPolicy: "read_only_after_grace",
    whatsappFeatureEnabled: isWhatsappEnabled(),
  };
};

export const listPublicPlans = async () => {
  const [rawPlans, policy] = await Promise.all([
    SubscriptionPlanModel.find({
      status: "active",
      isPublic: { $ne: false },
    })
      .sort({ displayOrder: 1, priceMinor: 1, createdAt: 1 })
      .lean(),
    buildPublicPolicyMeta(),
  ]);

  const plans = rawPlans
    .filter(isValidPublicPlan)
    .map((p) =>
      serializePublicPlan(p, {
        whatsappEnabled: policy.whatsappFeatureEnabled,
      }),
    );

  return { plans, policy };
};

export const getPublicPlanByCode = async (codeOrId) => {
  const raw = String(codeOrId ?? "").trim();
  if (!raw) {
    throw NotFoundException({ message: "Subscription plan not found" });
  }
  const conditions = [{ code: raw.toUpperCase() }];
  if (mongoose.Types.ObjectId.isValid(raw)) {
    conditions.push({ _id: raw });
  }

  const [plan, policy] = await Promise.all([
    SubscriptionPlanModel.findOne({
      $or: conditions,
      status: "active",
      isPublic: { $ne: false },
    }).lean(),
    buildPublicPolicyMeta(),
  ]);

  if (!isValidPublicPlan(plan)) {
    throw NotFoundException({ message: "Subscription plan not found" });
  }

  return {
    plan: serializePublicPlan(plan, {
      whatsappEnabled: policy.whatsappFeatureEnabled,
    }),
    policy,
  };
};

export const listPlans = async (query = {}) => {
  const filter = {};
  if (query.status) filter.status = query.status;
  return SubscriptionPlanModel.find(filter)
    .sort({ displayOrder: 1, priceMinor: 1, createdAt: 1 })
    .lean();
};

export const createPlan = async (input, actor, ip) => {
  const code = input.code.toUpperCase();
  if (await SubscriptionPlanModel.exists({ code })) {
    throw ConflictException({ message: "A subscription plan with this code already exists" });
  }
  const [plan] = await SubscriptionPlanModel.create([
    { ...input, code, createdBy: actor._id },
  ]);
  await logActivity({
    userId: actor._id,
    action: ActivityActionEnum.SUBSCRIPTION_PLAN_CREATED,
    entityType: "subscription_plan",
    entityId: plan._id,
    newValues: { name: plan.name, code: plan.code, priceMinor: plan.priceMinor },
    ip,
  });
  return plan.toObject();
};

export const updatePlan = async (id, patch, actor, ip) => {
  const plan = await SubscriptionPlanModel.findById(id);
  if (!plan) throw NotFoundException({ message: "Subscription plan not found" });
  const oldValues = {
    name: plan.name,
    priceMinor: plan.priceMinor,
    maxBranches: plan.maxBranches,
    maxStaff: plan.maxStaff,
    status: plan.status,
  };
  Object.assign(plan, patch);
  if (patch.features) {
    plan.features = {
      ...(plan.features?.toObject ? plan.features.toObject() : plan.features),
      ...patch.features,
    };
  }
  await plan.save();
  await logActivity({
    userId: actor._id,
    action: ActivityActionEnum.SUBSCRIPTION_PLAN_UPDATED,
    entityType: "subscription_plan",
    entityId: plan._id,
    oldValues,
    newValues: patch,
    ip,
  });
  return plan.toObject();
};

/**
 * Explicit Super Admin action to propagate a plan's current feature entitlements
 * and prescription AI quota to existing non-suspended, active/grace subscribers on
 * this plan. Preserves snapshot immutability by default (only runs when explicitly
 * triggered and confirmed) and NEVER modifies employee permissions (`UserModel.permissions`).
 */
export const syncPlanFeaturesToSubscribers = async (
  planId,
  { reason } = {},
  actor,
  ip,
) => {
  const plan = await SubscriptionPlanModel.findById(planId).lean();
  if (!plan) throw NotFoundException({ message: "Subscription plan not found" });

  const now = new Date();
  const syncedFeatures = {
    ocr: plan.features?.ocr ?? true,
    whatsapp: plan.features?.whatsapp ?? true,
    multiBranchAnalytics: plan.features?.multiBranchAnalytics ?? true,
    inventoryForecasting: plan.features?.inventoryForecasting !== false,
    aiPrescriptionScanner: Boolean(plan.features?.aiPrescriptionScanner),
    medicineProfitabilityAnalytics: Boolean(
      plan.features?.medicineProfitabilityAnalytics,
    ),
    aiPharmacyAssistant: Boolean(plan.features?.aiPharmacyAssistant),
  };
  const monthlyPrescriptionAiQuota = plan.monthlyPrescriptionAiQuota ?? 150;

  const filter = {
    planId: plan._id,
    status: SubscriptionStatusEnum.ACTIVE,
    $or: [{ expiresAt: { $gte: now } }, { graceEndsAt: { $gte: now } }],
  };

  const updateRes = await SubscriptionModel.updateMany(filter, {
    $set: {
      "planSnapshot.features": syncedFeatures,
      "planSnapshot.monthlyPrescriptionAiQuota": monthlyPrescriptionAiQuota,
    },
  });

  const affectedSubscriptionsCount =
    updateRes?.modifiedCount ?? updateRes?.matchedCount ?? 0;

  await logActivity({
    userId: actor._id,
    action: ActivityActionEnum.SUBSCRIPTION_PLAN_SYNCED,
    entityType: "subscription_plan",
    entityId: plan._id,
    newValues: {
      planCode: plan.code,
      planName: plan.name,
      syncedFeatures,
      monthlyPrescriptionAiQuota,
      matchedCount: updateRes?.matchedCount ?? 0,
      affectedSubscriptionsCount,
    },
    reason,
    ip,
  });

  return {
    planId: plan._id,
    planCode: plan.code,
    planName: plan.name,
    syncedFeatures,
    monthlyPrescriptionAiQuota,
    matchedCount: updateRes?.matchedCount ?? 0,
    affectedSubscriptionsCount,
  };
};

export const assignSubscriptionWithCash = async (
  { ownerId, planId, startsAt, amountMinor, collectedAt, referenceNote },
  voucherFile,
  actor,
  ip,
  { session: externalSession } = {},
) => {
  const ownerQuery = UserModel.findOne({
    _id: ownerId,
    role: RoleEnum.OWNER,
  });
  if (externalSession) ownerQuery.session(externalSession);
  const owner = await ownerQuery.lean();
  if (!owner) throw NotFoundException({ message: "Pharmacist owner not found" });

  const planQuery = SubscriptionPlanModel.findById(planId);
  if (externalSession) planQuery.session(externalSession);
  const plan = await planQuery.lean();
  if (!plan || plan.status !== "active") {
    throw BadRequestException({ message: "Subscription plan is not active" });
  }

  const platformSettings = await getPlatformSettings();
  const graceDays = platformSettings.subscriptionGraceDays ?? 7;

  const start = startsAt ? combineDateTime(startsAt) : new Date();
  const expiresAt = new Date(start.getTime() + plan.durationDays * 86_400_000);
  const graceEndsAt = new Date(expiresAt.getTime() + graceDays * 86_400_000);
  const collectDate = collectedAt ? combineDateTime(collectedAt) : new Date();

  const receiptSeq = await nextSequence(
    "subscription_cash_receipt",
    externalSession,
  );
  const receiptNumber = `SUB-RCP-${String(receiptSeq).padStart(6, "0")}`;

  const execute = async (session) => {
    let receiptFileId;
    if (voucherFile) {
      const saved = await savePrivateFile({
        file: voucherFile,
        category: FileCategoryEnum.SUBSCRIPTION_VOUCHER,
        subDir: "subscriptions",
        ownerId: owner._id,
        uploadedBy: actor._id,
        session,
      });
      receiptFileId = saved._id;
    }

    const [sub] = await SubscriptionModel.create(
      [
        {
          ownerId: owner._id,
          planId: plan._id,
          planSnapshot: buildSnapshot(plan),
          status: SubscriptionStatusEnum.ACTIVE,
          startsAt: start,
          expiresAt,
          graceEndsAt,
          quotaPeriodKey: new Date().toISOString().slice(0, 7),
          createdBy: actor._id,
        },
      ],
      { session },
    );

    const [collection] = await SubscriptionCashCollectionModel.create(
      [
        {
          receiptNumber,
          subscriptionId: sub._id,
          ownerId: owner._id,
          amountMinor,
          currency: plan.currency,
          paymentMethod: PaymentMethodEnum.CASH,
          collectedAt: collectDate,
          recordedBy: actor._id,
          referenceNote,
          receiptFileId,
        },
      ],
      { session },
    );

    await logActivity({
      userId: actor._id,
      ownerId: owner._id,
      action: ActivityActionEnum.SUBSCRIPTION_CREATED,
      entityType: "subscription",
      entityId: sub._id,
      newValues: {
        planCode: plan.code,
        expiresAt,
        receiptNumber,
        amountMinor,
        paymentMethod: PaymentMethodEnum.CASH,
      },
      ip,
      session,
    });

    return { subscription: sub.toObject(), cashCollection: collection.toObject() };
  };

  const result = externalSession
    ? await execute(externalSession)
    : await runInTransaction(execute);

  await notifyOwner({
    ownerId: owner._id,
    type: NotificationTypeEnum.SUBSCRIPTION_UPDATED,
    title: "Subscription Activated",
    titleAr: "تم تفعيل الاشتراك",
    message: `Plan ${plan.name} is active until ${expiresAt.toISOString().slice(0, 10)} (Cash Receipt ${receiptNumber}).`,
    messageAr: `تم تفعيل باقة ${plan.name} حتى ${expiresAt.toISOString().slice(0, 10)} (إيصال نقدي ${receiptNumber}).`,
    entityType: "subscription",
    entityId: result.subscription._id,
  });

  return result;
};

export const renewSubscription = async (
  id,
  { planId, durationDays, amountMinor, collectedAt, referenceNote },
  voucherFile,
  actor,
  ip,
) => {
  const existing = await SubscriptionModel.findById(id).lean();
  if (!existing) throw NotFoundException({ message: "Subscription not found" });

  const plan = await SubscriptionPlanModel.findById(
    planId ?? existing.planId,
  ).lean();
  if (!plan) throw NotFoundException({ message: "Subscription plan not found" });

  const platformSettings = await getPlatformSettings();
  const graceDays = platformSettings.subscriptionGraceDays ?? 7;
  const days = durationDays ?? plan.durationDays;

  const now = new Date();
  const baseDate =
    existing.expiresAt && new Date(existing.expiresAt) > now
      ? new Date(existing.expiresAt)
      : now;
  const newExpiresAt = new Date(baseDate.getTime() + days * 86_400_000);
  const newGraceEndsAt = new Date(
    newExpiresAt.getTime() + graceDays * 86_400_000,
  );
  const collectDate = collectedAt ? combineDateTime(collectedAt) : now;

  const receiptSeq = await nextSequence("subscription_cash_receipt");
  const receiptNumber = `SUB-RCP-${String(receiptSeq).padStart(6, "0")}`;

  const result = await runInTransaction(async (session) => {
    let receiptFileId;
    if (voucherFile) {
      const saved = await savePrivateFile({
        file: voucherFile,
        category: FileCategoryEnum.SUBSCRIPTION_VOUCHER,
        subDir: "subscriptions",
        ownerId: existing.ownerId,
        uploadedBy: actor._id,
        session,
      });
      receiptFileId = saved._id;
    }

    const updated = await SubscriptionModel.findByIdAndUpdate(
      id,
      {
        $set: {
          planId: plan._id,
          planSnapshot: buildSnapshot(plan),
          status: SubscriptionStatusEnum.ACTIVE,
          expiresAt: newExpiresAt,
          graceEndsAt: newGraceEndsAt,
          suspendedReason: undefined,
          notifiedExpiringAt: null,
          sentReminderIntervals: [],
        },
      },
      { new: true, session },
    ).lean();

    const [collection] = await SubscriptionCashCollectionModel.create(
      [
        {
          receiptNumber,
          subscriptionId: existing._id,
          ownerId: existing.ownerId,
          amountMinor,
          currency: plan.currency,
          paymentMethod: PaymentMethodEnum.CASH,
          collectedAt: collectDate,
          recordedBy: actor._id,
          referenceNote,
          receiptFileId,
        },
      ],
      { session },
    );

    await logActivity({
      userId: actor._id,
      ownerId: existing.ownerId,
      action: ActivityActionEnum.SUBSCRIPTION_RENEWED,
      entityType: "subscription",
      entityId: existing._id,
      oldValues: { expiresAt: existing.expiresAt, status: existing.status },
      newValues: {
        expiresAt: newExpiresAt,
        status: SubscriptionStatusEnum.ACTIVE,
        receiptNumber,
        amountMinor,
      },
      ip,
      session,
    });

    return { subscription: updated, cashCollection: collection.toObject() };
  });

  await notifyOwner({
    ownerId: existing.ownerId,
    type: NotificationTypeEnum.SUBSCRIPTION_UPDATED,
    title: "Subscription Renewed",
    titleAr: "تم تجديد الاشتراك",
    message: `Your subscription has been renewed until ${newExpiresAt.toISOString().slice(0, 10)} (Receipt ${receiptNumber}).`,
    messageAr: `تم تجديد اشتراكك حتى ${newExpiresAt.toISOString().slice(0, 10)} (إيصال ${receiptNumber}).`,
    entityType: "subscription",
    entityId: existing._id,
  });

  return result;
};

export const setSubscriptionStatus = async (id, { status, reason }, actor, ip) => {
  const sub = await SubscriptionModel.findById(id);
  if (!sub) throw NotFoundException({ message: "Subscription not found" });
  const old = sub.status;
  sub.status = status;
  sub.suspendedReason =
    status === SubscriptionStatusEnum.SUSPENDED ? reason : undefined;
  await sub.save();

  await logActivity({
    userId: actor._id,
    ownerId: sub.ownerId,
    action: ActivityActionEnum.SUBSCRIPTION_STATUS_CHANGED,
    entityType: "subscription",
    entityId: sub._id,
    oldValues: { status: old },
    newValues: { status },
    reason,
    ip,
  });
  return { ...sub.toObject(), effectiveStatus: resolveEffectiveStatus(sub) };
};

export const listSubscriptions = async (query) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "expiresAt", "status"],
    defaultSort: "createdAt:desc",
  });
  const filter = {};
  if (query.status) filter.status = query.status;
  if (query.ownerId) filter.ownerId = query.ownerId;

  const [rows, total] = await Promise.all([
    SubscriptionModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("ownerId", "fullName email phone status")
      .lean(),
    SubscriptionModel.countDocuments(filter),
  ]);
  const data = rows.map((r) => ({
    ...r,
    effectiveStatus: resolveEffectiveStatus(r),
  }));
  return { count: data.length, data, meta: buildMeta({ ...p, total }) };
};

export const getMySubscription = async (ownerId) => {
  const sub = await SubscriptionModel.findOne({ ownerId })
    .sort({ createdAt: -1 })
    .lean();
  const [branchesUsed, staffUsed, collections] = await Promise.all([
    PharmacyModel.countDocuments({ ownerId, status: "active" }),
    UserModel.countDocuments({
      ownerId,
      role: { $in: BRANCH_SCOPED_ROLES },
      status: "active",
    }),
    SubscriptionCashCollectionModel.find({ ownerId })
      .sort({ collectedAt: -1 })
      .limit(20)
      .populate("recordedBy", "fullName")
      .lean(),
  ]);

  const currentPeriodKey = new Date().toISOString().slice(0, 7);
  const samePeriod = sub?.quotaPeriodKey === currentPeriodKey;

  return {
    subscription: sub
      ? { ...sub, effectiveStatus: resolveEffectiveStatus(sub) }
      : null,
    usage: {
      branchesUsed,
      maxBranches: sub?.planSnapshot?.maxBranches ?? 0,
      staffUsed,
      maxStaff: sub?.planSnapshot?.maxStaff ?? 0,
      ocrUsedThisMonth: samePeriod ? (sub?.ocrUsedThisMonth ?? 0) : 0,
      monthlyOcrQuota: sub?.planSnapshot?.monthlyOcrQuota ?? 0,
      prescriptionAiUsedThisMonth: samePeriod
        ? (sub?.prescriptionAiUsedThisMonth ?? 0)
        : 0,
      monthlyPrescriptionAiQuota:
        sub?.planSnapshot?.monthlyPrescriptionAiQuota ?? 150,
      whatsappUsedThisMonth: samePeriod
        ? (sub?.whatsappUsedThisMonth ?? 0)
        : 0,
      monthlyWhatsappQuota: sub?.planSnapshot?.monthlyWhatsappQuota ?? 0,
    },
    cashCollections: collections,
  };
};

export const listCashCollections = async (query) => {
  const p = parsePagination(query, {
    sortable: ["collectedAt", "amountMinor", "createdAt"],
    defaultSort: "collectedAt:desc",
  });
  const filter = {};
  if (query.ownerId) filter.ownerId = query.ownerId;
  if (query.recordedBy) filter.recordedBy = query.recordedBy;
  if (query.from || query.to) {
    filter.collectedAt = {};
    if (query.from) filter.collectedAt.$gte = combineDateTime(query.from);
    if (query.to) filter.collectedAt.$lte = combineDateTime(query.to, "23:59");
  }

  const [rows, total, sumAgg] = await Promise.all([
    SubscriptionCashCollectionModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("ownerId", "fullName email")
      .populate("recordedBy", "fullName email")
      .lean(),
    SubscriptionCashCollectionModel.countDocuments(filter),
    SubscriptionCashCollectionModel.aggregate([
      { $match: filter },
      { $group: { _id: null, totalCollectedMinor: { $sum: "$amountMinor" } } },
    ]),
  ]);

  return {
    count: rows.length,
    data: rows,
    totalCollectedMinor: sumAgg[0]?.totalCollectedMinor ?? 0,
    meta: buildMeta({ ...p, total }),
  };
};
