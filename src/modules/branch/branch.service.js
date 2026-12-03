import {
  ActivityActionEnum,
  BranchStatusEnum,
  RoleEnum,
  ShiftStatusEnum,
} from "../../common/enum/index.js";
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "../../common/exceptions/index.js";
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
  if (user.role === RoleEnum.STAFF) {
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
      ...b,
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
  return { ...branch, staffCount };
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

  try {
    const [branch] = await PharmacyModel.create([
      { ...input, ownerId: user.ownerId, createdBy: user._id },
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
  Object.assign(branch, patch);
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
