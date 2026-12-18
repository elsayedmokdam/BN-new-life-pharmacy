import mongoose from "mongoose";
import {
  ActivityActionEnum,
  RoleEnum,
  UserStatusEnum,
  BRANCH_SCOPED_ROLES,
} from "../../common/enum/index.js";
import {
  ConflictException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { hash } from "../../common/security/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { runInTransaction } from "../../common/services/db.transaction.js";
import {
  buildMeta,
  escapeRegex,
  parsePagination,
} from "../../common/utils/index.js";
import {
  PharmacyModel,
  SessionModel,
  SubscriptionModel,
  UserModel,
} from "../../DB/models/index.js";
import { resolveEffectiveStatus } from "../../middleware/subscription.middleware.js";
import { bootstrapTenantDefaults } from "../settings/settings.service.js";
import { assignSubscriptionWithCash } from "../subscription/subscription.service.js";

const stripOwner = (u) => {
  const { passwordHash, failedLoginAttempts, __v, ...rest } = u.toObject
    ? u.toObject()
    : u;
  return rest;
};

export const listOwners = async (query) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "fullName", "email", "status"],
    defaultSort: "createdAt:desc",
  });
  const filter = { role: RoleEnum.OWNER };
  if (query.status) filter.status = query.status;
  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search), "i");
    filter.$or = [{ fullName: rx }, { email: rx }, { phone: rx }];
  }

  const [owners, total] = await Promise.all([
    UserModel.find(filter).sort(p.sort).skip(p.skip).limit(p.limit).lean(),
    UserModel.countDocuments(filter),
  ]);

  const ownerIds = owners.map((o) => o._id);
  const [branchCounts, staffCounts, subs] = await Promise.all([
    PharmacyModel.aggregate([
      { $match: { ownerId: { $in: ownerIds } } },
      { $group: { _id: "$ownerId", count: { $sum: 1 } } },
    ]),
    UserModel.aggregate([
      { $match: { ownerId: { $in: ownerIds }, role: { $in: BRANCH_SCOPED_ROLES } } },
      { $group: { _id: "$ownerId", count: { $sum: 1 } } },
    ]),
    SubscriptionModel.aggregate([
      { $match: { ownerId: { $in: ownerIds } } },
      { $sort: { createdAt: -1 } },
      { $group: { _id: "$ownerId", latest: { $first: "$$ROOT" } } },
    ]),
  ]);

  const bMap = new Map(branchCounts.map((x) => [String(x._id), x.count]));
  const sMap = new Map(staffCounts.map((x) => [String(x._id), x.count]));
  const subMap = new Map(subs.map((x) => [String(x._id), x.latest]));

  const data = owners.map((o) => {
    const sub = subMap.get(String(o._id));
    return {
      ...stripOwner(o),
      branchesCount: bMap.get(String(o._id)) ?? 0,
      staffCount: sMap.get(String(o._id)) ?? 0,
      subscription: sub
        ? {
            _id: sub._id,
            planName: sub.planSnapshot?.name,
            status: resolveEffectiveStatus(sub),
            expiresAt: sub.expiresAt,
          }
        : null,
    };
  });

  return { count: data.length, data, meta: buildMeta({ ...p, total }) };
};

export const getOwner = async (id) => {
  const owner = await UserModel.findOne({
    _id: id,
    role: RoleEnum.OWNER,
  }).lean();
  if (!owner) throw NotFoundException({ message: "Pharmacist owner not found" });
  const [branches, staffCount, subscriptions] = await Promise.all([
    PharmacyModel.find({ ownerId: owner._id })
      .select("name address phone status createdAt")
      .sort({ createdAt: -1 })
      .lean(),
    UserModel.countDocuments({ ownerId: owner._id, role: { $in: BRANCH_SCOPED_ROLES } }),
    SubscriptionModel.find({ ownerId: owner._id })
      .sort({ createdAt: -1 })
      .limit(10)
      .lean(),
  ]);
  return {
    ...stripOwner(owner),
    branches,
    staffCount,
    subscriptions: subscriptions.map((s) => ({
      ...s,
      effectiveStatus: resolveEffectiveStatus(s),
    })),
  };
};

export const createOwner = async (input, actor, ip) => {
  if (await UserModel.exists({ email: input.email })) {
    throw ConflictException({ message: "Email already exists" });
  }
  const passwordHash = await hash(input.password);
  const ownerId = new mongoose.Types.ObjectId();

  const created = await runInTransaction(async (session) => {
    const [owner] = await UserModel.create(
      [
        {
          _id: ownerId,
          fullName: input.fullName,
          email: input.email,
          phone: input.phone,
          passwordHash,
          role: RoleEnum.OWNER,
          ownerId,
          createdBy: actor._id,
        },
      ],
      { session },
    );

    await bootstrapTenantDefaults({
      ownerId,
      businessName: input.businessName ?? input.fullName,
      session,
    });

    await logActivity({
      userId: actor._id,
      ownerId,
      action: ActivityActionEnum.OWNER_CREATED,
      entityType: "owner",
      entityId: owner._id,
      newValues: { fullName: owner.fullName, email: owner.email },
      ip,
      session,
    });

    let subscriptionResult = null;
    if (input.planId && input.cashCollectedMinor) {
      subscriptionResult = await assignSubscriptionWithCash(
        {
          ownerId,
          planId: input.planId,
          amountMinor: input.cashCollectedMinor,
          referenceNote: input.referenceNote,
        },
        null,
        actor,
        ip,
        { session },
      );
    }

    return { owner: stripOwner(owner), subscriptionResult };
  });

  return created.subscriptionResult
    ? { ...created.owner, ...created.subscriptionResult }
    : created.owner;
};

export const updateOwner = async (id, patch, actor, ip) => {
  const owner = await UserModel.findOne({ _id: id, role: RoleEnum.OWNER });
  if (!owner) throw NotFoundException({ message: "Pharmacist owner not found" });
  if (
    patch.email &&
    patch.email !== owner.email &&
    (await UserModel.exists({ email: patch.email }))
  ) {
    throw ConflictException({ message: "Email already exists" });
  }
  const oldValues = {
    fullName: owner.fullName,
    email: owner.email,
    phone: owner.phone,
  };
  if (patch.fullName !== undefined) owner.fullName = patch.fullName;
  if (patch.email !== undefined) owner.email = patch.email;
  if (patch.phone !== undefined) owner.phone = patch.phone;
  await owner.save();

  await logActivity({
    userId: actor._id,
    ownerId: owner._id,
    action: ActivityActionEnum.OWNER_UPDATED,
    entityType: "owner",
    entityId: owner._id,
    oldValues,
    newValues: patch,
    ip,
  });
  return stripOwner(owner);
};

export const setOwnerStatus = async (id, status, actor, ip) => {
  const owner = await UserModel.findOne({ _id: id, role: RoleEnum.OWNER });
  if (!owner) throw NotFoundException({ message: "Pharmacist owner not found" });
  const oldStatus = owner.status;
  owner.status = status;
  await owner.save();

  if (status === UserStatusEnum.INACTIVE) {
    // Revoke all sessions of the owner AND all staff belonging to this tenant
    const tenantUsers = await UserModel.find({ ownerId: owner._id })
      .select("_id")
      .lean();
    await SessionModel.updateMany(
      {
        userId: { $in: tenantUsers.map((u) => u._id) },
        revokedAt: { $exists: false },
      },
      { revokedAt: new Date() },
    );
  }

  await logActivity({
    userId: actor._id,
    ownerId: owner._id,
    action: ActivityActionEnum.OWNER_STATUS_CHANGED,
    entityType: "owner",
    entityId: owner._id,
    oldValues: { status: oldStatus },
    newValues: { status },
    ip,
  });
  return stripOwner(owner);
};
