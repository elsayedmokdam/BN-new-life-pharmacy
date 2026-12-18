import {
  ActivityActionEnum,
  RoleEnum,
  BRANCH_SCOPED_ROLES,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import {
  buildMeta,
  parsePagination,
  toObjectId,
} from "../../common/utils/index.js";
import {
  PharmacyModel,
  ShiftScheduleModel,
  UserModel,
} from "../../DB/models/index.js";
import {
  allowedBranchFilter,
  assertBranchAccess,
} from "../../middleware/authorization.middleware.js";

const WEEK_MINUTES = 7 * 1440;

export const parseTimeMinutes = (hhmm) => {
  const [h, m] = String(hhmm || "00:00")
    .split(":")
    .map(Number);
  return h * 60 + m;
};

/**
 * Expands a weekly schedule (including overnight shifts crossing midnight or
 * Saturday -> Sunday week boundary) into normalized [startMin, endMin) intervals
 * in [0, 10080).
 */
export const computeScheduleIntervals = (daysOfWeek = [], startTime, endTime) => {
  const startM = parseTimeMinutes(startTime);
  const endM = parseTimeMinutes(endTime);
  const isOvernight = endM <= startM;
  const duration = isOvernight ? 1440 - startM + endM : endM - startM;
  if (duration <= 0) return [];

  const intervals = [];
  for (const day of new Set(daysOfWeek)) {
    const absStart = day * 1440 + startM;
    const absEnd = absStart + duration;
    if (absEnd <= WEEK_MINUTES) {
      intervals.push([absStart, absEnd]);
    } else {
      intervals.push([absStart, WEEK_MINUTES]);
      intervals.push([0, absEnd - WEEK_MINUTES]);
    }
  }
  return intervals;
};

const intervalsOverlap = (aList, bList) => {
  for (const [aStart, aEnd] of aList) {
    for (const [bStart, bEnd] of bList) {
      if (aStart < bEnd && bStart < aEnd) return true;
    }
  }
  return false;
};

/**
 * Pure overlap detector for an employee across schedules (including overnight wrap).
 */
export const detectEmployeeScheduleConflicts = (candidate, existingSchedules) => {
  const candEmpSet = new Set((candidate.assignedEmployeeIds ?? []).map(String));
  const candIntervals = computeScheduleIntervals(
    candidate.daysOfWeek,
    candidate.startTime,
    candidate.endTime,
  );
  const conflicts = [];

  for (const ex of existingSchedules) {
    if (!ex.isActive) continue;
    if (candidate._id && String(ex._id) === String(candidate._id)) continue;
    const sharedEmpIds = (ex.assignedEmployeeIds ?? [])
      .map(String)
      .filter((id) => candEmpSet.has(id));
    if (!sharedEmpIds.length) continue;

    const exIntervals = computeScheduleIntervals(
      ex.daysOfWeek,
      ex.startTime,
      ex.endTime,
    );
    if (intervalsOverlap(candIntervals, exIntervals)) {
      conflicts.push({
        scheduleId: String(ex._id),
        scheduleName: ex.name,
        sharedEmployeeIds: sharedEmpIds,
      });
    }
  }
  return conflicts;
};

const validateBranchAndEmployees = async (ownerId, branchId, employeeIds) => {
  const branch = await PharmacyModel.findOne({ _id: branchId, ownerId }).lean();
  if (!branch) {
    throw NotFoundException({ message: "Branch not found in this pharmacy" });
  }
  const uniqueEmpIds = [...new Set(employeeIds.map(String))];
  const validStaff = await UserModel.find({
    _id: { $in: uniqueEmpIds.map(toObjectId) },
    ownerId,
    role: { $in: [...BRANCH_SCOPED_ROLES, RoleEnum.OWNER] },
  })
    .select("_id")
    .lean();
  if (validStaff.length !== uniqueEmpIds.length) {
    throw BadRequestException({
      message: "One or more assigned employees do not belong to this pharmacy",
    });
  }
  return uniqueEmpIds.map(toObjectId);
};

export const listShiftSchedules = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "name", "startTime"],
    defaultSort: "createdAt:desc",
  });
  const filter = { ownerId: user.ownerId };
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) {
    filter.branchId =
      typeof branchScope === "object" && Array.isArray(branchScope.$in)
        ? { $in: branchScope.$in.map(toObjectId) }
        : toObjectId(branchScope);
  }
  if (query.employeeId) filter.assignedEmployeeIds = toObjectId(query.employeeId);
  if (typeof query.isActive === "boolean") filter.isActive = query.isActive;

  const [rows, total] = await Promise.all([
    ShiftScheduleModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate("assignedEmployeeIds", "fullName email phone status")
      .lean(),
    ShiftScheduleModel.countDocuments(filter),
  ]);

  return {
    count: rows.length,
    data: rows,
    meta: buildMeta({ ...p, total }),
  };
};

export const createShiftSchedule = async (input, user, ip) => {
  if (input.startTime === input.endTime) {
    throw BadRequestException({
      message: "Shift start time and end time cannot be identical",
    });
  }
  if (
    input.effectiveFrom &&
    input.effectiveTo &&
    new Date(input.effectiveTo) < new Date(input.effectiveFrom)
  ) {
    throw BadRequestException({
      message: "effectiveTo cannot be earlier than effectiveFrom",
    });
  }

  await assertBranchAccess(user, input.branchId, { requireActive: true });
  const assignedEmployeeIds = await validateBranchAndEmployees(
    user.ownerId,
    input.branchId,
    input.assignedEmployeeIds,
  );
  const daysOfWeek = [...new Set(input.daysOfWeek)].sort((a, b) => a - b);
  const isOvernight =
    parseTimeMinutes(input.endTime) <= parseTimeMinutes(input.startTime);

  if (input.isActive !== false) {
    const existing = await ShiftScheduleModel.find({
      ownerId: user.ownerId,
      isActive: true,
      assignedEmployeeIds: { $in: assignedEmployeeIds },
    }).lean();
    const conflicts = detectEmployeeScheduleConflicts(
      {
        daysOfWeek,
        startTime: input.startTime,
        endTime: input.endTime,
        assignedEmployeeIds,
      },
      existing,
    );
    if (conflicts.length > 0 && !input.allowOverlapOverride) {
      throw ConflictException({
        message: `Employee shift schedule overlaps with existing schedule "${conflicts[0].scheduleName}". Enable overlap override if intentional.`,
        extra: { conflicts },
      });
    }
  }

  const [created] = await ShiftScheduleModel.create([
    {
      ownerId: user.ownerId,
      branchId: input.branchId,
      name: input.name.trim(),
      daysOfWeek,
      startTime: input.startTime,
      endTime: input.endTime,
      isOvernight,
      assignedEmployeeIds,
      graceMinutesOverride: input.graceMinutesOverride ?? null,
      effectiveFrom: input.effectiveFrom ? new Date(input.effectiveFrom) : null,
      effectiveTo: input.effectiveTo ? new Date(input.effectiveTo) : null,
      allowOverlapOverride: Boolean(input.allowOverlapOverride),
      isActive: input.isActive ?? true,
      notes: input.notes?.trim() || null,
      createdBy: user._id,
      updatedBy: user._id,
    },
  ]);

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: input.branchId,
    action: ActivityActionEnum.SHIFT_SCHEDULE_CREATED,
    entityType: "shift_schedule",
    entityId: created._id,
    newValues: {
      name: created.name,
      daysOfWeek,
      startTime: created.startTime,
      endTime: created.endTime,
      isOvernight,
      allowOverlapOverride: created.allowOverlapOverride,
      assignedCount: assignedEmployeeIds.length,
    },
    ip,
  });

  return ShiftScheduleModel.findById(created._id)
    .populate("branchId", "name")
    .populate("assignedEmployeeIds", "fullName email phone status")
    .lean();
};

export const updateShiftSchedule = async (id, input, user, ip) => {
  const schedule = await ShiftScheduleModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!schedule) {
    throw NotFoundException({ message: "Shift schedule not found" });
  }

  await assertBranchAccess(user, schedule.branchId);
  const nextBranchId = input.branchId ?? schedule.branchId;
  if (input.branchId && String(input.branchId) !== String(schedule.branchId)) {
    await assertBranchAccess(user, input.branchId, { requireActive: true });
    const branchExists = await PharmacyModel.exists({
      _id: input.branchId,
      ownerId: user.ownerId,
    });
    if (!branchExists) {
      throw NotFoundException({ message: "Branch not found" });
    }
  }
  const nextEmployees = input.assignedEmployeeIds
    ? await validateBranchAndEmployees(
        user.ownerId,
        nextBranchId,
        input.assignedEmployeeIds,
      )
    : schedule.assignedEmployeeIds;
  const nextDays = input.daysOfWeek
    ? [...new Set(input.daysOfWeek)].sort((a, b) => a - b)
    : schedule.daysOfWeek;
  const nextStart = input.startTime ?? schedule.startTime;
  const nextEnd = input.endTime ?? schedule.endTime;
  const nextActive = input.isActive ?? schedule.isActive;
  const nextOverride =
    input.allowOverlapOverride ?? schedule.allowOverlapOverride;

  if (nextStart === nextEnd) {
    throw BadRequestException({
      message: "Shift start time and end time cannot be identical",
    });
  }

  if (nextActive) {
    const existing = await ShiftScheduleModel.find({
      ownerId: user.ownerId,
      isActive: true,
      _id: { $ne: schedule._id },
      assignedEmployeeIds: { $in: nextEmployees },
    }).lean();
    const conflicts = detectEmployeeScheduleConflicts(
      {
        _id: schedule._id,
        daysOfWeek: nextDays,
        startTime: nextStart,
        endTime: nextEnd,
        assignedEmployeeIds: nextEmployees,
      },
      existing,
    );
    if (conflicts.length > 0 && !nextOverride) {
      throw ConflictException({
        message: `Employee shift schedule overlaps with existing schedule "${conflicts[0].scheduleName}". Enable overlap override if intentional.`,
        extra: { conflicts },
      });
    }
  }

  schedule.branchId = nextBranchId;
  if (input.name !== undefined) schedule.name = input.name.trim();
  schedule.daysOfWeek = nextDays;
  schedule.startTime = nextStart;
  schedule.endTime = nextEnd;
  schedule.isOvernight =
    parseTimeMinutes(nextEnd) <= parseTimeMinutes(nextStart);
  schedule.assignedEmployeeIds = nextEmployees;
  if (input.graceMinutesOverride !== undefined) {
    schedule.graceMinutesOverride = input.graceMinutesOverride;
  }
  if (input.effectiveFrom !== undefined) {
    schedule.effectiveFrom = input.effectiveFrom
      ? new Date(input.effectiveFrom)
      : null;
  }
  if (input.effectiveTo !== undefined) {
    schedule.effectiveTo = input.effectiveTo ? new Date(input.effectiveTo) : null;
  }
  schedule.allowOverlapOverride = Boolean(nextOverride);
  schedule.isActive = Boolean(nextActive);
  if (input.notes !== undefined) schedule.notes = input.notes?.trim() || null;
  schedule.updatedBy = user._id;

  await schedule.save();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: schedule.branchId,
    action: ActivityActionEnum.SHIFT_SCHEDULE_UPDATED,
    entityType: "shift_schedule",
    entityId: schedule._id,
    newValues: {
      name: schedule.name,
      daysOfWeek: schedule.daysOfWeek,
      startTime: schedule.startTime,
      endTime: schedule.endTime,
      isActive: schedule.isActive,
    },
    ip,
  });

  return ShiftScheduleModel.findById(schedule._id)
    .populate("branchId", "name")
    .populate("assignedEmployeeIds", "fullName email phone status")
    .lean();
};

export const deactivateShiftSchedule = async (id, user, ip) => {
  const schedule = await ShiftScheduleModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!schedule) {
    throw NotFoundException({ message: "Shift schedule not found" });
  }
  schedule.isActive = false;
  schedule.updatedBy = user._id;
  await schedule.save();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: schedule.branchId,
    action: ActivityActionEnum.SHIFT_SCHEDULE_UPDATED,
    entityType: "shift_schedule",
    entityId: schedule._id,
    newValues: { isActive: false },
    ip,
  });

  return { _id: schedule._id, isActive: false };
};
