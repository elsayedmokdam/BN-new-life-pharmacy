import {
  ActivityActionEnum,
  BranchStatusEnum,
  RoleEnum,
  ShiftStatusEnum,
  isBranchScopedRole,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import {
  GEOFENCE_DEFAULT_RADIUS_METERS,
  GEOFENCE_MAX_RADIUS_METERS,
  GEOFENCE_MIN_RADIUS_METERS,
} from "../../config.js";
import {
  isValidCoordinatePair,
  sanitizeBranchForRole,
} from "../geofence/geofence.service.js";
import { logActivity } from "../../common/services/activity.service.js";
import {
  buildMeta,
  escapeRegex,
  parsePagination,
  resolvePeriod,
} from "../../common/utils/index.js";
import {
  PharmacyModel,
  ShiftHandoverModel,
  ShiftModel,
  StaffPharmacyModel,
} from "../../DB/models/index.js";
import { assertBranchAccess } from "../../middleware/authorization.middleware.js";
import { getLatestTenantSubscription } from "../../middleware/subscription.middleware.js";
import {
  computeFinancialSummary,
  computeInventoryValuation,
} from "../accounting/profit.service.js";

export const listBranches = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "name", "status"],
    defaultSort: "createdAt:desc",
    maxLimit: 200,
  });
  const filter = { ownerId: user.ownerId };
  if (isBranchScopedRole(user.role)) {
    filter._id = { $in: user.assignedBranchIds };
  }
  if (query.status) filter.status = query.status;
  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search), "i");
    filter.$or = [{ name: rx }, { address: rx }, { phone: rx }];
  }

  const [branches, total] = await Promise.all([
    PharmacyModel.find(filter).sort(p.sort).skip(p.skip).limit(p.limit).lean(),
    PharmacyModel.countDocuments(filter),
  ]);

  const branchIds = branches.map((b) => b._id);
  const [staffCounts, openShifts] = await Promise.all([
    StaffPharmacyModel.aggregate([
      { $match: { ownerId: user.ownerId, branchId: { $in: branchIds } } },
      { $group: { _id: "$branchId", count: { $sum: 1 } } },
    ]),
    ShiftModel.find({
      ownerId: user.ownerId,
      branchId: { $in: branchIds },
      status: ShiftStatusEnum.OPEN,
    })
      .select("branchId employeeId openedAt")
      .populate("employeeId", "fullName")
      .lean(),
  ]);

  const scMap = new Map(staffCounts.map((s) => [String(s._id), s.count]));
  const shMap = new Map(openShifts.map((s) => [String(s.branchId), s]));

  const data = branches.map((b) => {
    const sh = shMap.get(String(b._id));
    return {
      ...sanitizeBranchForRole(b, user.role),
      staffCount: scMap.get(String(b._id)) ?? 0,
      hasOpenShift: !!sh,
      activeShift: sh
        ? {
            _id: sh._id,
            employeeName: sh.employeeId?.fullName,
            openedAt: sh.openedAt,
          }
        : null,
    };
  });

  return { count: data.length, data, meta: buildMeta({ ...p, total }) };
};

export const getBranch = async (id, user) => {
  const branch = await assertBranchAccess(user, id, { requireActive: false });
  const staffCount = await StaffPharmacyModel.countDocuments({
    ownerId: user.ownerId,
    branchId: branch._id,
  });
  return { ...sanitizeBranchForRole(branch, user.role), staffCount };
};

const normalizeGeofencePatch = (input, existingBranch = null) => {
  const nextEnabled =
    input.geofenceEnabled !== undefined
      ? Boolean(input.geofenceEnabled)
      : Boolean(existingBranch?.geofenceEnabled);

  let nextLocation = existingBranch?.location
    ? {
        latitude: existingBranch.location.latitude ?? null,
        longitude: existingBranch.location.longitude ?? null,
      }
    : { latitude: null, longitude: null };

  if (input.location === null) {
    nextLocation = { latitude: null, longitude: null };
  } else if (input.location && typeof input.location === "object") {
    nextLocation = {
      latitude: Number(input.location.latitude),
      longitude: Number(input.location.longitude),
    };
  }

  const nextRadius =
    input.allowedRadius !== undefined
      ? Number(input.allowedRadius)
      : (existingBranch?.allowedRadius ?? GEOFENCE_DEFAULT_RADIUS_METERS);

  if (
    !Number.isFinite(nextRadius) ||
    nextRadius < GEOFENCE_MIN_RADIUS_METERS ||
    nextRadius > GEOFENCE_MAX_RADIUS_METERS
  ) {
    throw BadRequestException({
      message: `Allowed radius must be between ${GEOFENCE_MIN_RADIUS_METERS} and ${GEOFENCE_MAX_RADIUS_METERS} meters`,
    });
  }

  if (
    nextLocation.latitude !== null ||
    nextLocation.longitude !== null
  ) {
    if (!isValidCoordinatePair(nextLocation.latitude, nextLocation.longitude)) {
      throw BadRequestException({
        message: "Valid latitude (-90..90) and longitude (-180..180) are required",
      });
    }
  }

  if (
    nextEnabled &&
    !isValidCoordinatePair(nextLocation.latitude, nextLocation.longitude)
  ) {
    throw BadRequestException({
      message: "Branch coordinates must be set before enabling geofencing",
    });
  }

  return {
    location: nextLocation,
    allowedRadius: Math.round(nextRadius),
    geofenceEnabled: nextEnabled,
  };
};

export const getBranchGeofence = async (id, user, ip) => {
  if (user.role !== RoleEnum.OWNER) {
    await logActivity({
      userId: user._id,
      ownerId: user.ownerId ?? null,
      branchId: id,
      action: ActivityActionEnum.GEOFENCE_CONFIG_UNAUTHORIZED,
      entityType: "branch",
      entityId: id,
      reason: "non_owner_read_geofence_config",
      ip,
    });
    throw ForbiddenException({
      message: "Only the Pharmacy Owner can view or manage branch geofencing configuration",
    });
  }

  const branch = await PharmacyModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  })
    .select("_id name address status location allowedRadius geofenceEnabled updatedAt")
    .lean();
  if (!branch) throw NotFoundException({ message: "Branch not found" });

  return {
    branchId: branch._id,
    branchName: branch.name,
    address: branch.address,
    status: branch.status,
    ...sanitizeBranchForRole(branch, user.role),
    limits: {
      minRadiusMeters: GEOFENCE_MIN_RADIUS_METERS,
      maxRadiusMeters: GEOFENCE_MAX_RADIUS_METERS,
      defaultRadiusMeters: GEOFENCE_DEFAULT_RADIUS_METERS,
    },
  };
};

export const updateBranchGeofence = async (id, input, user, ip) => {
  if (user.role !== RoleEnum.OWNER) {
    await logActivity({
      userId: user._id,
      ownerId: user.ownerId ?? null,
      branchId: id,
      action: ActivityActionEnum.GEOFENCE_CONFIG_UNAUTHORIZED,
      entityType: "branch",
      entityId: id,
      reason: "non_owner_update_geofence_config",
      ip,
    });
    throw ForbiddenException({
      message: "Only the Pharmacy Owner can modify branch geofencing configuration",
    });
  }

  const branch = await PharmacyModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!branch) throw NotFoundException({ message: "Branch not found" });

  const oldValues = {
    geofenceEnabled: Boolean(branch.geofenceEnabled),
    allowedRadius: branch.allowedRadius ?? GEOFENCE_DEFAULT_RADIUS_METERS,
    hasCoordinates: isValidCoordinatePair(
      branch.location?.latitude,
      branch.location?.longitude,
    ),
  };

  const normalized = normalizeGeofencePatch(input, branch);
  branch.location = normalized.location;
  branch.allowedRadius = normalized.allowedRadius;
  branch.geofenceEnabled = normalized.geofenceEnabled;
  await branch.save();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: branch._id,
    action: ActivityActionEnum.GEOFENCE_CONFIG_UPDATED,
    entityType: "branch",
    entityId: branch._id,
    oldValues,
    newValues: {
      geofenceEnabled: normalized.geofenceEnabled,
      allowedRadius: normalized.allowedRadius,
      hasCoordinates: isValidCoordinatePair(
        normalized.location.latitude,
        normalized.location.longitude,
      ),
    },
    ip,
  });

  return sanitizeBranchForRole(branch.toObject(), user.role);
};

export const createBranch = async (input, user, ip) => {
  const sub = await getLatestTenantSubscription(user.ownerId);
  const maxBranches = sub?.planSnapshot?.maxBranches ?? 50;
  const activeCount = await PharmacyModel.countDocuments({
    ownerId: user.ownerId,
    status: BranchStatusEnum.ACTIVE,
  });
  if (sub && activeCount >= maxBranches) {
    throw ForbiddenException({
      message: `Branch limit reached (${maxBranches}) for your current subscription plan`,
    });
  }

  const geofencePatch =
    input.location !== undefined ||
    input.allowedRadius !== undefined ||
    input.geofenceEnabled !== undefined
      ? normalizeGeofencePatch(input, null)
      : {};

  try {
    const [branch] = await PharmacyModel.create([
      { ...input, ...geofencePatch, ownerId: user.ownerId, createdBy: user._id },
    ]);
    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      branchId: branch._id,
      action: ActivityActionEnum.BRANCH_CREATED,
      entityType: "branch",
      entityId: branch._id,
      newValues: input,
      ip,
    });
    return branch.toObject();
  } catch (e) {
    if (e.code === 11000) {
      throw ConflictException({
        message: "A branch with this name already exists",
      });
    }
    throw e;
  }
};

export const updateBranch = async (id, patch, user, ip) => {
  const branch = await PharmacyModel.findOne({ _id: id, ownerId: user.ownerId });
  if (!branch) throw NotFoundException({ message: "Branch not found" });
  const oldValues = {
    name: branch.name,
    address: branch.address,
    phone: branch.phone,
  };
  const geofenceChanged =
    patch.location !== undefined ||
    patch.allowedRadius !== undefined ||
    patch.geofenceEnabled !== undefined;
  const resolvedPatch = geofenceChanged
    ? { ...patch, ...normalizeGeofencePatch(patch, branch) }
    : patch;
  Object.assign(branch, resolvedPatch);
  try {
    await branch.save();
  } catch (e) {
    if (e.code === 11000) {
      throw ConflictException({
        message: "A branch with this name already exists",
      });
    }
    throw e;
  }
  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: branch._id,
    action: ActivityActionEnum.BRANCH_UPDATED,
    entityType: "branch",
    entityId: branch._id,
    oldValues,
    newValues: patch,
    ip,
  });
  return branch.toObject();
};

export const setBranchStatus = async (id, status, user, ip) => {
  const branch = await PharmacyModel.findOne({ _id: id, ownerId: user.ownerId });
  if (!branch) throw NotFoundException({ message: "Branch not found" });

  if (status === BranchStatusEnum.INACTIVE) {
    const openShift = await ShiftModel.exists({
      branchId: branch._id,
      status: ShiftStatusEnum.OPEN,
    });
    if (openShift) {
      throw ConflictException({
        message: "Cannot deactivate a branch with an active open shift",
      });
    }
  } else {
    const sub = await getLatestTenantSubscription(user.ownerId);
    const activeCount = await PharmacyModel.countDocuments({
      ownerId: user.ownerId,
      status: BranchStatusEnum.ACTIVE,
      _id: { $ne: branch._id },
    });
    if (sub && activeCount >= sub.planSnapshot.maxBranches) {
      throw ForbiddenException({
        message: `Branch limit reached (${sub.planSnapshot.maxBranches}) for your current subscription plan`,
      });
    }
  }

  const oldStatus = branch.status;
  branch.status = status;
  await branch.save();
  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: branch._id,
    action: ActivityActionEnum.BRANCH_STATUS_CHANGED,
    entityType: "branch",
    entityId: branch._id,
    oldValues: { status: oldStatus },
    newValues: { status },
    ip,
  });
  return branch.toObject();
};

export const compareBranches = async (query, user) => {
  const range = resolvePeriod(query);
  const branches = await PharmacyModel.find({ ownerId: user.ownerId })
    .sort({ name: 1 })
    .lean();

  const rows = await Promise.all(
    branches.map(async (b) => {
      const [fin, val, handoverDiff] = await Promise.all([
        computeFinancialSummary({
          ownerId: user.ownerId,
          branchId: b._id,
          fromDate: range.fromDate,
          toDate: range.toDate,
        }),
        computeInventoryValuation({ ownerId: user.ownerId, branchId: b._id }),
        ShiftHandoverModel.aggregate([
          {
            $match: {
              ownerId: user.ownerId,
              branchId: b._id,
              ...(range.fromDate && range.toDate
                ? {
                    handedOverAt: { $gte: range.fromDate, $lte: range.toDate },
                  }
                : {}),
            },
          },
          {
            $group: {
              _id: null,
              handoversCount: { $sum: 1 },
              netDifferenceMinor: { $sum: "$differenceMinor" },
            },
          },
        ]),
      ]);
      return {
        branchId: b._id,
        branchName: b.name,
        status: b.status,
        ...fin,
        inventoryValueMinor: val.totalInventoryValueMinor,
        handoversCount: handoverDiff[0]?.handoversCount ?? 0,
        cashDifferenceMinor: handoverDiff[0]?.netDifferenceMinor ?? 0,
      };
    }),
  );

  return {
    period: { period: range.period, from: range.from, to: range.to },
    branches: rows,
  };
};
