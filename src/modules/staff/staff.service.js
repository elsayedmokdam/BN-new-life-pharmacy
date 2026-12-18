import {
  ActivityActionEnum,
  BRANCH_SCOPED_ROLES,
  RoleEnum,
  UserStatusEnum,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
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
  ActivityLogModel,
  PharmacyModel,
  SessionModel,
  StaffPharmacyModel,
  UserModel,
} from "../../DB/models/index.js";
import { getLatestTenantSubscription } from "../../middleware/subscription.middleware.js";

const stripStaff = (u) => {
  const { passwordHash, failedLoginAttempts, __v, ...rest } = u.toObject
    ? u.toObject()
    : u;
  return {
    ...rest,
    geofenceEnabled:
      typeof rest.geofenceEnabled === "boolean" ? rest.geofenceEnabled : null,
  };
};

const verifyOwnerBranches = async (ownerId, branchIds, { session } = {}) => {
  const uniqueIds = [...new Set(branchIds.map(String))];
  const count = await PharmacyModel.countDocuments({
    _id: { $in: uniqueIds },
    ownerId,
  }).session(session ?? null);
  if (count !== uniqueIds.length) {
    throw BadRequestException({
      message: "One or more selected branches do not belong to your account",
    });
  }
  return uniqueIds;
};

export const listStaff = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "fullName", "email", "status"],
    defaultSort: "createdAt:desc",
  });
  const filter = {
    ownerId: user.ownerId,
    role: query.role ?? { $in: BRANCH_SCOPED_ROLES },
  };
  if (query.status) filter.status = query.status;
  if (query.geofenceEnabled === "true") {
    filter.geofenceEnabled = true;
  } else if (query.geofenceEnabled === "false") {
    filter.geofenceEnabled = false;
  }
  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search), "i");
    filter.$or = [{ fullName: rx }, { email: rx }, { phone: rx }];
  }
  if (query.branchId) {
    const links = await StaffPharmacyModel.find({
      ownerId: user.ownerId,
      branchId: query.branchId,
    })
      .select("staffId")
      .lean();
    filter._id = { $in: links.map((l) => l.staffId) };
  }

  const [staff, total] = await Promise.all([
    UserModel.find(filter).sort(p.sort).skip(p.skip).limit(p.limit).lean(),
    UserModel.countDocuments(filter),
  ]);

  const staffIds = staff.map((s) => s._id);
  const links = await StaffPharmacyModel.find({
    ownerId: user.ownerId,
    staffId: { $in: staffIds },
  })
    .populate("branchId", "name status geofenceEnabled")
    .lean();

  const byStaff = new Map();
  for (const l of links) {
    const k = String(l.staffId);
    const list = byStaff.get(k) ?? [];
    if (l.branchId) list.push(l.branchId);
    byStaff.set(k, list);
  }

  const data = staff.map((s) => ({
    ...stripStaff(s),
    branches: byStaff.get(String(s._id)) ?? [],
  }));
  return { count: data.length, data, meta: buildMeta({ ...p, total }) };
};

export const getStaff = async (id, user) => {
  const staff = await UserModel.findOne({
    _id: id,
    ownerId: user.ownerId,
    role: { $in: BRANCH_SCOPED_ROLES },
  }).lean();
  if (!staff) throw NotFoundException({ message: "Staff member not found" });

  const [links, recentActivity] = await Promise.all([
    StaffPharmacyModel.find({ staffId: staff._id, ownerId: user.ownerId })
      .populate("branchId", "name address status geofenceEnabled")
      .lean(),
    ActivityLogModel.find({ userId: staff._id, ownerId: user.ownerId })
      .sort({ createdAt: -1 })
      .limit(30)
      .lean(),
  ]);

  return {
    ...stripStaff(staff),
    branches: links.map((l) => l.branchId).filter(Boolean),
    recentActivity,
  };
};

export const createStaff = async (input, user, ip) => {
  const sub = await getLatestTenantSubscription(user.ownerId);
  const activeStaff = await UserModel.countDocuments({
    ownerId: user.ownerId,
    role: { $in: BRANCH_SCOPED_ROLES },
    status: UserStatusEnum.ACTIVE,
  });
  if (sub && activeStaff >= sub.planSnapshot.maxStaff) {
    throw ForbiddenException({
      message: `Staff limit reached (${sub.planSnapshot.maxStaff}) for your current subscription plan`,
    });
  }
  if (await UserModel.exists({ email: input.email })) {
    throw ConflictException({ message: "Email already exists" });
  }

  const assignedRole =
    input.role === RoleEnum.BRANCH_ADMIN ? RoleEnum.BRANCH_ADMIN : RoleEnum.STAFF;
  const geofenceSetting =
    typeof input.geofenceEnabled === "boolean" ? input.geofenceEnabled : null;

  const passwordHash = await hash(input.password);
  const created = await runInTransaction(async (session) => {
    const branchIds = await verifyOwnerBranches(user.ownerId, input.branchIds, {
      session,
    });
    const [staff] = await UserModel.create(
      [
        {
          fullName: input.fullName,
          email: input.email,
          phone: input.phone,
          passwordHash,
          role: assignedRole,
          ownerId: user.ownerId,
          geofenceEnabled: geofenceSetting,
          permissions: input.permissions ?? {},
          createdBy: user._id,
        },
      ],
      { session },
    );

    await StaffPharmacyModel.create(
      branchIds.map((branchId) => ({
        ownerId: user.ownerId,
        staffId: staff._id,
        branchId,
        assignedBy: user._id,
      })),
      { session, ordered: true },
    );

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      action: ActivityActionEnum.STAFF_CREATED,
      entityType: "staff",
      entityId: staff._id,
      newValues: {
        fullName: staff.fullName,
        email: staff.email,
        role: staff.role,
        geofenceEnabled: staff.geofenceEnabled,
        branchIds,
        permissions: staff.permissions,
      },
      ip,
      session,
    });

    return staff;
  });

  return getStaff(created._id, user);
};

export const updateStaff = async (id, patch, user, ip) => {
  const staff = await UserModel.findOne({
    _id: id,
    ownerId: user.ownerId,
    role: { $in: BRANCH_SCOPED_ROLES },
  });
  if (!staff) throw NotFoundException({ message: "Staff member not found" });

  if (
    patch.email &&
    patch.email !== staff.email &&
    (await UserModel.exists({ email: patch.email }))
  ) {
    throw ConflictException({ message: "Email already exists" });
  }

  const prevRole = staff.role;
  const prevGeofence =
    typeof staff.geofenceEnabled === "boolean" ? staff.geofenceEnabled : null;
  const oldValues = {
    fullName: staff.fullName,
    email: staff.email,
    phone: staff.phone,
    role: prevRole,
    geofenceEnabled: prevGeofence,
    permissions: staff.permissions,
  };

  await runInTransaction(async (session) => {
    if (patch.fullName !== undefined) staff.fullName = patch.fullName;
    if (patch.email !== undefined) staff.email = patch.email;
    if (patch.phone !== undefined) staff.phone = patch.phone;
    if (patch.role !== undefined && BRANCH_SCOPED_ROLES.includes(patch.role)) {
      staff.role = patch.role;
    }
    if (patch.geofenceEnabled !== undefined) {
      staff.geofenceEnabled =
        typeof patch.geofenceEnabled === "boolean"
          ? patch.geofenceEnabled
          : null;
    }
    if (patch.permissions) {
      staff.permissions = {
        ...(staff.permissions?.toObject
          ? staff.permissions.toObject()
          : staff.permissions),
        ...patch.permissions,
      };
    }
    await staff.save({ session });

    let prevBranchIds = null;
    let nextBranchIds = null;
    if (patch.branchIds) {
      const existingLinks = await StaffPharmacyModel.find({
        staffId: staff._id,
        ownerId: user.ownerId,
      })
        .select("branchId")
        .session(session)
        .lean();
      prevBranchIds = existingLinks.map((l) => String(l.branchId)).sort();
      const branchIds = await verifyOwnerBranches(
        user.ownerId,
        patch.branchIds,
        { session },
      );
      nextBranchIds = [...branchIds].sort();
      await StaffPharmacyModel.deleteMany(
        { staffId: staff._id, ownerId: user.ownerId },
        { session },
      );
      await StaffPharmacyModel.create(
        branchIds.map((branchId) => ({
          ownerId: user.ownerId,
          staffId: staff._id,
          branchId,
          assignedBy: user._id,
        })),
        { session, ordered: true },
      );
    }

    const roleChanged = patch.role !== undefined && staff.role !== prevRole;
    const geofenceChanged =
      patch.geofenceEnabled !== undefined &&
      staff.geofenceEnabled !== prevGeofence;
    const branchesChanged =
      prevBranchIds !== null &&
      nextBranchIds !== null &&
      JSON.stringify(prevBranchIds) !== JSON.stringify(nextBranchIds);

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      action: patch.permissions
        ? ActivityActionEnum.STAFF_PERMISSIONS_CHANGED
        : ActivityActionEnum.STAFF_UPDATED,
      entityType: "staff",
      entityId: staff._id,
      oldValues,
      newValues: patch,
      ip,
      session,
    });

    if (roleChanged) {
      await logActivity({
        userId: user._id,
        ownerId: user.ownerId,
        action: ActivityActionEnum.STAFF_ROLE_CHANGED,
        entityType: "staff",
        entityId: staff._id,
        oldValues: { role: prevRole },
        newValues: { role: staff.role },
        ip,
        session,
      });
    }

    if (branchesChanged) {
      await logActivity({
        userId: user._id,
        ownerId: user.ownerId,
        action: ActivityActionEnum.STAFF_BRANCHES_CHANGED,
        entityType: "staff",
        entityId: staff._id,
        oldValues: { branchIds: prevBranchIds },
        newValues: { branchIds: nextBranchIds },
        ip,
        session,
      });
    }

    if (geofenceChanged) {
      await logActivity({
        userId: user._id,
        ownerId: user.ownerId,
        action: ActivityActionEnum.USER_GEOFENCE_UPDATED,
        entityType: "staff",
        entityId: staff._id,
        oldValues: { geofenceEnabled: prevGeofence },
        newValues: { geofenceEnabled: staff.geofenceEnabled },
        ip,
        session,
      });
    }
  });

  return getStaff(id, user);
};

export const setStaffGeofence = async (id, geofenceEnabled, user, ip) => {
  const staff = await UserModel.findOne({
    _id: id,
    ownerId: user.ownerId,
    role: { $in: BRANCH_SCOPED_ROLES },
  });
  if (!staff) throw NotFoundException({ message: "Staff member not found" });

  const oldVal =
    typeof staff.geofenceEnabled === "boolean" ? staff.geofenceEnabled : null;
  staff.geofenceEnabled = Boolean(geofenceEnabled);
  await staff.save();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    action: ActivityActionEnum.USER_GEOFENCE_UPDATED,
    entityType: "staff",
    entityId: staff._id,
    oldValues: { geofenceEnabled: oldVal },
    newValues: { geofenceEnabled: staff.geofenceEnabled },
    ip,
  });

  return stripStaff(staff);
};

export const setStaffStatus = async (id, status, user, ip) => {
  const staff = await UserModel.findOne({
    _id: id,
    ownerId: user.ownerId,
    role: { $in: BRANCH_SCOPED_ROLES },
  });
  if (!staff) throw NotFoundException({ message: "Staff member not found" });

  if (status === UserStatusEnum.ACTIVE && staff.status !== UserStatusEnum.ACTIVE) {
    const sub = await getLatestTenantSubscription(user.ownerId);
    const activeStaff = await UserModel.countDocuments({
      ownerId: user.ownerId,
      role: { $in: BRANCH_SCOPED_ROLES },
      status: UserStatusEnum.ACTIVE,
    });
    if (sub && activeStaff >= sub.planSnapshot.maxStaff) {
      throw ForbiddenException({
        message: `Staff limit reached (${sub.planSnapshot.maxStaff}) for your current subscription plan`,
      });
    }
  }

  const oldStatus = staff.status;
  staff.status = status;
  await staff.save();

  if (status === UserStatusEnum.INACTIVE) {
    await SessionModel.updateMany(
      { userId: staff._id, revokedAt: { $exists: false } },
      { revokedAt: new Date() },
    );
  }

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    action: ActivityActionEnum.STAFF_STATUS_CHANGED,
    entityType: "staff",
    entityId: staff._id,
    oldValues: { status: oldStatus },
    newValues: { status },
    ip,
  });

  return stripStaff(staff);
};

export const resetStaffPassword = async (id, { newPassword }, user, ip) => {
  const staff = await UserModel.findOne({
    _id: id,
    ownerId: user.ownerId,
    role: { $in: BRANCH_SCOPED_ROLES },
  });
  if (!staff) throw NotFoundException({ message: "Staff member not found" });

  staff.passwordHash = await hash(newPassword);
  staff.failedLoginAttempts = 0;
  staff.lockedUntil = undefined;
  await staff.save();

  await SessionModel.updateMany(
    { userId: staff._id, revokedAt: { $exists: false } },
    { revokedAt: new Date() },
  );

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    action: ActivityActionEnum.STAFF_PASSWORD_RESET,
    entityType: "staff",
    entityId: staff._id,
    ip,
  });
};
