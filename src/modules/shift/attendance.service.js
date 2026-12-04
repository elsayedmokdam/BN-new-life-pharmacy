import { DateTime } from "luxon";
import { BUSINESS_TIMEZONE } from "../../config.js";
import {
  ActivityActionEnum,
  AttendanceStatusEnum,
  NotificationTypeEnum,
} from "../../common/enum/index.js";
import { NotFoundException } from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { notifyOwner } from "../../common/services/notification.service.js";
import {
  buildMeta,
  parsePagination,
  toObjectId,
} from "../../common/utils/index.js";
import {
  SettingModel,
  ShiftAttendanceModel,
  ShiftScheduleModel,
} from "../../DB/models/index.js";
import { getTenantSettings } from "../settings/settings.service.js";
import { parseTimeMinutes } from "./schedule.service.js";

/**
 * Pure attendance evaluator given schedule window, grace period, optional actual shift start, and current time.
 */
export const computeAttendanceEvaluation = ({
  scheduledStartAt,
  scheduledEndAt,
  actualOpenedAt = null,
  graceMinutes = 15,
  now = new Date(),
}) => {
  const startMs = new Date(scheduledStartAt).getTime();
  const endMs = new Date(scheduledEndAt).getTime();
  const graceMs = Math.max(0, Math.trunc(graceMinutes || 0)) * 60_000;

  if (actualOpenedAt) {
    const actualMs = new Date(actualOpenedAt).getTime();
    const delayMinutes = Math.max(0, Math.floor((actualMs - startMs) / 60_000));
    const status =
      actualMs > startMs + graceMs
        ? AttendanceStatusEnum.LATE
        : AttendanceStatusEnum.ON_TIME;
    return { status, delayMinutes };
  }

  const nowMs = new Date(now).getTime();
  if (nowMs >= endMs) {
    return {
      status: AttendanceStatusEnum.MISSED,
      delayMinutes: Math.max(0, Math.floor((endMs - startMs) / 60_000)),
    };
  }
  if (nowMs > startMs + graceMs) {
    return {
      status: AttendanceStatusEnum.LATE,
      delayMinutes: Math.max(0, Math.floor((nowMs - startMs) / 60_000)),
    };
  }
  return { status: AttendanceStatusEnum.NOT_STARTED, delayMinutes: 0 };
};

/**
 * Computes exact UTC Date objects for a businessDate ("YYYY-MM-DD") + HH:mm start/end in tenant timezone.
 */
export const buildScheduledWindow = (
  businessDate,
  startTime,
  endTime,
  timezone = BUSINESS_TIMEZONE,
) => {
  const tz = timezone || BUSINESS_TIMEZONE;
  const [sh, sm] = startTime.split(":").map(Number);
  const [eh, em] = endTime.split(":").map(Number);
  const baseDay = DateTime.fromISO(businessDate, { zone: tz }).startOf("day");
  const startDt = baseDay.set({ hour: sh, minute: sm, second: 0, millisecond: 0 });
  const isOvernight = parseTimeMinutes(endTime) <= parseTimeMinutes(startTime);
  const endDt = (isOvernight ? baseDay.plus({ days: 1 }) : baseDay).set({
    hour: eh,
    minute: em,
    second: 0,
    millisecond: 0,
  });
  return {
    scheduledStartAt: startDt.toJSDate(),
    scheduledEndAt: endDt.toJSDate(),
    weekdayJs: baseDay.weekday % 7, // Luxon Mon=1..Sun=7 -> JS Sun=0..Sat=6
  };
};

/**
 * Idempotently materializes daily ShiftAttendanceModel rows for an owner on a given businessDate.
 */
export const materializeSchedulesForDate = async ({
  ownerId,
  businessDate,
  timezone = BUSINESS_TIMEZONE,
  defaultGraceMinutes = 15,
}) => {
  const tz = timezone || BUSINESS_TIMEZONE;
  const dayDt = DateTime.fromISO(businessDate, { zone: tz }).startOf("day");
  const weekdayJs = dayDt.weekday % 7;
  const dayStart = dayDt.toJSDate();
  const dayEnd = dayDt.endOf("day").toJSDate();

  const schedules = await ShiftScheduleModel.find({
    ownerId,
    isActive: true,
    daysOfWeek: weekdayJs,
    $and: [
      { $or: [{ effectiveFrom: null }, { effectiveFrom: { $lte: dayEnd } }] },
      { $or: [{ effectiveTo: null }, { effectiveTo: { $gte: dayStart } }] },
    ],
  }).lean();

  if (!schedules.length) return 0;

  const ops = [];
  for (const sched of schedules) {
    const { scheduledStartAt, scheduledEndAt } = buildScheduledWindow(
      businessDate,
      sched.startTime,
      sched.endTime,
      tz,
    );
    const graceMinutes =
      typeof sched.graceMinutesOverride === "number"
        ? sched.graceMinutesOverride
        : defaultGraceMinutes;

    for (const empId of sched.assignedEmployeeIds ?? []) {
      ops.push({
        updateOne: {
          filter: {
            ownerId,
            scheduleId: sched._id,
            employeeId: empId,
            businessDate,
          },
          update: {
            $setOnInsert: {
              ownerId,
              branchId: sched.branchId,
              scheduleId: sched._id,
              employeeId: empId,
              businessDate,
              scheduleNameSnapshot: sched.name,
              scheduledStartAt,
              scheduledEndAt,
              graceMinutes,
              status: AttendanceStatusEnum.NOT_STARTED,
              delayMinutes: 0,
            },
          },
          upsert: true,
        },
      });
    }
  }

  if (ops.length) {
    await ShiftAttendanceModel.bulkWrite(ops, { ordered: false }).catch(
      () => {},
    );
  }
  return ops.length;
};

/**
 * Links an actual opened ShiftModel to its matching scheduled ShiftAttendanceModel record.
 */
export const linkOpenedShiftToAttendance = async ({ shift, ownerId }) => {
  const settings = await getTenantSettings(ownerId);
  const tz = settings.timezone || BUSINESS_TIMEZONE;
  const defaultGrace = settings.shiftLateGraceMinutes ?? 15;
  const openedDt = DateTime.fromJSDate(new Date(shift.openedAt), { zone: tz });
  const todayStr = openedDt.toISODate();
  const yesterdayStr = openedDt.minus({ days: 1 }).toISODate();

  await Promise.all([
    materializeSchedulesForDate({
      ownerId,
      businessDate: todayStr,
      timezone: tz,
      defaultGraceMinutes: defaultGrace,
    }),
    materializeSchedulesForDate({
      ownerId,
      businessDate: yesterdayStr,
      timezone: tz,
      defaultGraceMinutes: defaultGrace,
    }),
  ]);

  const openedAt = new Date(shift.openedAt);
  const windowStart = new Date(openedAt.getTime() - 16 * 3600_000);
  const windowEnd = new Date(openedAt.getTime() + 3 * 3600_000);

  const candidates = await ShiftAttendanceModel.find({
    ownerId,
    branchId: shift.branchId,
    employeeId: shift.employeeId,
    linkedShiftId: null,
    scheduledStartAt: { $gte: windowStart, $lte: windowEnd },
    scheduledEndAt: { $gte: openedAt },
  }).sort({ scheduledStartAt: 1 });

  if (!candidates.length) return null;

  const target = candidates[0];
  const evaluation = computeAttendanceEvaluation({
    scheduledStartAt: target.scheduledStartAt,
    scheduledEndAt: target.scheduledEndAt,
    actualOpenedAt: openedAt,
    graceMinutes: target.graceMinutes ?? defaultGrace,
    now: openedAt,
  });

  target.linkedShiftId = shift._id;
  target.actualOpenedAt = openedAt;
  target.delayMinutes = evaluation.delayMinutes;
  if (target.status !== AttendanceStatusEnum.EXCUSED) {
    target.status = evaluation.status;
  }
  await target.save();
  return target.toObject();
};

/**
 * Cluster-safe 5-minute periodic job:
 * - Materializes active schedules for today (and yesterday for overnight)
 * - Detects late / missed shifts after grace period
 * - Dispatches ONE-TIME Owner alert per attendance occurrence via alertKey
 */
export const checkLateShiftAttendance = async (now = new Date()) => {
  const activeOwnerIds = await ShiftScheduleModel.distinct("ownerId", {
    isActive: true,
  });
  if (!activeOwnerIds.length) return { notified: 0, missed: 0 };

  const settingsDocs = await SettingModel.find({
    scope: "tenant",
    ownerId: { $in: activeOwnerIds },
  })
    .select("ownerId timezone shiftLateGraceMinutes")
    .lean();
  const settingsMap = new Map(settingsDocs.map((s) => [String(s.ownerId), s]));

  for (const ownerId of activeOwnerIds) {
    const s = settingsMap.get(String(ownerId));
    const tz = s?.timezone || BUSINESS_TIMEZONE;
    const defaultGrace = s?.shiftLateGraceMinutes ?? 15;
    const nowDt = DateTime.fromJSDate(now, { zone: tz });
    await materializeSchedulesForDate({
      ownerId,
      businessDate: nowDt.toISODate(),
      timezone: tz,
      defaultGraceMinutes: defaultGrace,
    });
    await materializeSchedulesForDate({
      ownerId,
      businessDate: nowDt.minus({ days: 1 }).toISODate(),
      timezone: tz,
      defaultGraceMinutes: defaultGrace,
    });
  }

  // Evaluate unstarted attendance records whose scheduledStartAt has already passed
  const openRecords = await ShiftAttendanceModel.find({
    linkedShiftId: null,
    status: { $in: [AttendanceStatusEnum.NOT_STARTED, AttendanceStatusEnum.LATE] },
    scheduledStartAt: { $lte: now },
  })
    .populate("employeeId", "fullName")
    .populate("branchId", "name");

  let notified = 0;
  let missed = 0;

  for (const rec of openRecords) {
    const evaluation = computeAttendanceEvaluation({
      scheduledStartAt: rec.scheduledStartAt,
      scheduledEndAt: rec.scheduledEndAt,
      actualOpenedAt: null,
      graceMinutes: rec.graceMinutes ?? 15,
      now,
    });

    if (evaluation.status === AttendanceStatusEnum.NOT_STARTED) continue;

    if (evaluation.status === AttendanceStatusEnum.MISSED) {
      await ShiftAttendanceModel.updateOne(
        { _id: rec._id, linkedShiftId: null },
        {
          $set: {
            status: AttendanceStatusEnum.MISSED,
            delayMinutes: evaluation.delayMinutes,
          },
        },
      );
      missed += 1;
    }

    // One-time notification claim when lateNotifiedAt is still null
    if (!rec.lateNotifiedAt) {
      const claimed = await ShiftAttendanceModel.findOneAndUpdate(
        { _id: rec._id, lateNotifiedAt: null, linkedShiftId: null },
        {
          $set: {
            status: evaluation.status,
            delayMinutes: evaluation.delayMinutes,
            lateNotifiedAt: now,
          },
        },
        { new: true },
      );
      if (claimed) {
        const empName = rec.employeeId?.fullName || "Staff Member";
        const branchName = rec.branchId?.name || "Branch";
        const schedName = rec.scheduleNameSnapshot || "Scheduled Shift";

        await notifyOwner({
          ownerId: rec.ownerId,
          branchId: rec.branchId?._id ?? rec.branchId,
          type: NotificationTypeEnum.SHIFT_LATE,
          preferenceKey: "shiftLateAlerts",
          alertKey: `shift_late:${rec._id}`,
          title: `Late Shift Start — ${empName}`,
          titleAr: `تأخر في بدء الوردية — ${empName}`,
          message: `${empName} has not opened scheduled shift "${schedName}" at ${branchName} (${evaluation.delayMinutes} min late).`,
          messageAr: `لم يبدأ ${empName} الوردية المجدولة "${schedName}" في فرع ${branchName} (تأخر ${evaluation.delayMinutes} دقيقة).`,
          severity:
            evaluation.status === AttendanceStatusEnum.MISSED
              ? "critical"
              : "warning",
          entityType: "shift_attendance",
          entityId: rec._id,
          actionUrl: "/owner/shifts?tab=attendance",
          metadata: {
            employeeName: empName,
            branchName,
            scheduleName: schedName,
            businessDate: rec.businessDate,
            delayMinutes: evaluation.delayMinutes,
            status: evaluation.status,
          },
        });
        notified += 1;
      }
    } else if (
      evaluation.status === AttendanceStatusEnum.LATE &&
      rec.delayMinutes !== evaluation.delayMinutes
    ) {
      await ShiftAttendanceModel.updateOne(
        { _id: rec._id, linkedShiftId: null },
        { $set: { delayMinutes: evaluation.delayMinutes } },
      );
    }
  }

  return { notified, missed };
};

export const listShiftAttendance = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["scheduledStartAt", "businessDate", "delayMinutes", "status"],
    defaultSort: "scheduledStartAt:desc",
  });

  const settings = await getTenantSettings(user.ownerId);
  const tz = settings.timezone || BUSINESS_TIMEZONE;
  const defaultGrace = settings.shiftLateGraceMinutes ?? 15;
  const todayStr = DateTime.now().setZone(tz).toISODate();

  // Materialize requested date or today on-demand so Owner immediately sees scheduled rows
  const targetDate = query.date || query.to || todayStr;
  await materializeSchedulesForDate({
    ownerId: user.ownerId,
    businessDate: targetDate,
    timezone: tz,
    defaultGraceMinutes: defaultGrace,
  });

  const filter = { ownerId: user.ownerId };
  if (query.branchId) filter.branchId = toObjectId(query.branchId);
  if (query.employeeId) filter.employeeId = toObjectId(query.employeeId);
  if (query.status) filter.status = query.status;
  if (query.date) {
    filter.businessDate = query.date;
  } else if (query.from || query.to) {
    filter.businessDate = {};
    if (query.from) filter.businessDate.$gte = query.from;
    if (query.to) filter.businessDate.$lte = query.to;
  }

  const [rows, total] = await Promise.all([
    ShiftAttendanceModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("branchId", "name")
      .populate("employeeId", "fullName email phone")
      .populate("linkedShiftId", "openedAt closedAt status")
      .lean(),
    ShiftAttendanceModel.countDocuments(filter),
  ]);

  // Dynamically refresh live status for unstarted records on read
  const now = new Date();
  const enriched = rows.map((r) => {
    if (
      !r.linkedShiftId &&
      r.status !== AttendanceStatusEnum.EXCUSED &&
      r.status !== AttendanceStatusEnum.MISSED
    ) {
      const ev = computeAttendanceEvaluation({
        scheduledStartAt: r.scheduledStartAt,
        scheduledEndAt: r.scheduledEndAt,
        actualOpenedAt: null,
        graceMinutes: r.graceMinutes ?? defaultGrace,
        now,
      });
      return { ...r, status: ev.status, delayMinutes: ev.delayMinutes };
    }
    return r;
  });

  return {
    count: enriched.length,
    data: enriched,
    meta: buildMeta({ ...p, total }),
  };
};

export const excuseShiftAttendance = async (id, { reason }, user, ip) => {
  const rec = await ShiftAttendanceModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!rec) {
    throw NotFoundException({ message: "Attendance record not found" });
  }
  const prevStatus = rec.status;
  rec.status = AttendanceStatusEnum.EXCUSED;
  rec.excusedReason = reason.trim();
  rec.excusedBy = user._id;
  await rec.save();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    branchId: rec.branchId,
    action: ActivityActionEnum.ATTENDANCE_UPDATED,
    entityType: "shift_attendance",
    entityId: rec._id,
    oldValues: { status: prevStatus },
    newValues: { status: AttendanceStatusEnum.EXCUSED },
    reason: reason.trim(),
    ip,
  });

  return ShiftAttendanceModel.findById(rec._id)
    .populate("branchId", "name")
    .populate("employeeId", "fullName email phone")
    .populate("linkedShiftId", "openedAt closedAt status")
    .lean();
};
