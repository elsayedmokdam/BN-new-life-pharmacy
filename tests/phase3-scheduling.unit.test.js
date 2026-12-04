import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AttendanceStatusEnum } from "../src/common/enum/index.js";
import {
  computeScheduleIntervals,
  detectEmployeeScheduleConflicts,
} from "../src/modules/shift/schedule.service.js";
import {
  buildScheduledWindow,
  computeAttendanceEvaluation,
} from "../src/modules/shift/attendance.service.js";

describe("Phase 3 — Shift Scheduling & Attendance Monitoring", () => {
  it("computes overnight schedule intervals including Saturday-to-Sunday wrap", () => {
    const intervals = computeScheduleIntervals([6], "22:00", "06:00");
    assert.equal(intervals.length, 2);
    assert.deepEqual(intervals[0], [6 * 1440 + 22 * 60, 7 * 1440]);
    assert.deepEqual(intervals[1], [0, 6 * 60]);
  });

  it("detects employee schedule overlaps across overnight boundaries", () => {
    const existing = [
      {
        _id: "sched-1",
        name: "Night Shift",
        daysOfWeek: [6], // Sat 22:00 -> Sun 06:00
        startTime: "22:00",
        endTime: "06:00",
        assignedEmployeeIds: ["emp-1"],
        isActive: true,
      },
    ];

    const overlapping = detectEmployeeScheduleConflicts(
      {
        daysOfWeek: [0], // Sun 05:00 -> 13:00 overlaps Sat night!
        startTime: "05:00",
        endTime: "13:00",
        assignedEmployeeIds: ["emp-1"],
      },
      existing,
    );
    assert.equal(overlapping.length, 1);
    assert.equal(overlapping[0].scheduleId, "sched-1");

    const nonOverlapping = detectEmployeeScheduleConflicts(
      {
        daysOfWeek: [0], // Sun 06:00 -> 14:00 (exact boundary touch is allowed)
        startTime: "06:00",
        endTime: "14:00",
        assignedEmployeeIds: ["emp-1"],
      },
      existing,
    );
    assert.equal(nonOverlapping.length, 0);
  });

  it("builds timezone-accurate overnight windows", () => {
    const win = buildScheduledWindow("2026-06-15", "22:00", "06:00", "Africa/Cairo");
    const durationHours =
      (win.scheduledEndAt.getTime() - win.scheduledStartAt.getTime()) / 3600_000;
    assert.equal(durationHours, 8);
  });

  it("evaluates on_time, late, not_started, and missed attendance with grace period", () => {
    const start = new Date("2026-06-15T06:00:00Z");
    const end = new Date("2026-06-15T14:00:00Z");

    // Opened 10 min after start with 15 min grace -> on_time
    const onTime = computeAttendanceEvaluation({
      scheduledStartAt: start,
      scheduledEndAt: end,
      actualOpenedAt: new Date("2026-06-15T06:10:00Z"),
      graceMinutes: 15,
    });
    assert.equal(onTime.status, AttendanceStatusEnum.ON_TIME);
    assert.equal(onTime.delayMinutes, 10);

    // Opened 25 min after start with 15 min grace -> late
    const lateOpen = computeAttendanceEvaluation({
      scheduledStartAt: start,
      scheduledEndAt: end,
      actualOpenedAt: new Date("2026-06-15T06:25:00Z"),
      graceMinutes: 15,
    });
    assert.equal(lateOpen.status, AttendanceStatusEnum.LATE);
    assert.equal(lateOpen.delayMinutes, 25);

    // Not opened yet, still within grace -> not_started
    const withinGrace = computeAttendanceEvaluation({
      scheduledStartAt: start,
      scheduledEndAt: end,
      actualOpenedAt: null,
      graceMinutes: 15,
      now: new Date("2026-06-15T06:12:00Z"),
    });
    assert.equal(withinGrace.status, AttendanceStatusEnum.NOT_STARTED);

    // Not opened yet, past grace -> late
    const unstartedLate = computeAttendanceEvaluation({
      scheduledStartAt: start,
      scheduledEndAt: end,
      actualOpenedAt: null,
      graceMinutes: 15,
      now: new Date("2026-06-15T06:30:00Z"),
    });
    assert.equal(unstartedLate.status, AttendanceStatusEnum.LATE);
    assert.equal(unstartedLate.delayMinutes, 30);

    // Past end without opening -> missed
    const missed = computeAttendanceEvaluation({
      scheduledStartAt: start,
      scheduledEndAt: end,
      actualOpenedAt: null,
      graceMinutes: 15,
      now: new Date("2026-06-15T14:05:00Z"),
    });
    assert.equal(missed.status, AttendanceStatusEnum.MISSED);
  });
});
