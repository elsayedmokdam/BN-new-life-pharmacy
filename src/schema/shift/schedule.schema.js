import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import { AttendanceStatusEnum } from "../../common/enum/index.js";

const hhmmRegex = /^([01]\d|2[0-3]):[0-5]\d$/;

export const listShiftSchedulesSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      employeeId: f.optionalId(lang),
      isActive: z
        .enum(["true", "false"])
        .transform((v) => v === "true")
        .optional(),
    }),
    headers: f.header(),
  });

export const createShiftScheduleSchema = (lang) =>
  z.object({
    body: z.strictObject({
      branchId: f.mongoId(lang),
      name: z.string().trim().min(2).max(120),
      daysOfWeek: z
        .array(z.number().int().min(0).max(6))
        .min(1, "Select at least one day of the week")
        .max(7),
      startTime: z.string().regex(hhmmRegex, "Start time must be HH:mm"),
      endTime: z.string().regex(hhmmRegex, "End time must be HH:mm"),
      assignedEmployeeIds: z
        .array(f.mongoId(lang))
        .min(1, "Assign at least one employee")
        .max(50),
      graceMinutesOverride: z.number().int().min(0).max(240).nullable().optional(),
      effectiveFrom: f.optionalDate(lang),
      effectiveTo: f.optionalDate(lang),
      allowOverlapOverride: z.boolean().optional().default(false),
      isActive: z.boolean().optional().default(true),
      notes: f.optionalText(1000),
    }),
    headers: f.header(),
  });

export const updateShiftScheduleSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      branchId: f.optionalId(lang),
      name: z.string().trim().min(2).max(120).optional(),
      daysOfWeek: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
      startTime: z.string().regex(hhmmRegex, "Start time must be HH:mm").optional(),
      endTime: z.string().regex(hhmmRegex, "End time must be HH:mm").optional(),
      assignedEmployeeIds: z.array(f.mongoId(lang)).min(1).max(50).optional(),
      graceMinutesOverride: z.number().int().min(0).max(240).nullable().optional(),
      effectiveFrom: f.optionalDate(lang).nullable().optional(),
      effectiveTo: f.optionalDate(lang).nullable().optional(),
      allowOverlapOverride: z.boolean().optional(),
      isActive: z.boolean().optional(),
      notes: f.optionalText(1000),
    }),
    headers: f.header(),
  });

export const listAttendanceSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      employeeId: f.optionalId(lang),
      status: z.enum(Object.values(AttendanceStatusEnum)).optional(),
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      from: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      to: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    }),
    headers: f.header(),
  });

export const excuseAttendanceSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      reason: z
        .string()
        .trim()
        .min(3, "Excuse reason must be at least 3 characters")
        .max(500),
    }),
    headers: f.header(),
  });
