import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import { BRANCH_SCOPED_ROLES, UserStatusEnum } from "../../common/enum/index.js";
import { BOOLEAN_PERMISSION_KEYS } from "../../common/permissions.catalog.js";

const branchRoleSchema = z.enum(BRANCH_SCOPED_ROLES);

const permissionsSchema = (lang) => {
  const shape = { maxDiscountBps: f.rateBps(lang).optional() };
  for (const key of BOOLEAN_PERMISSION_KEYS) {
    shape[key] = z.boolean().optional();
  }
  return z.strictObject(shape).optional();
};

export const listStaffSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      status: z.enum(Object.values(UserStatusEnum)).optional(),
      role: branchRoleSchema.optional(),
      geofenceEnabled: z.enum(["true", "false"]).optional(),
      branchId: f.optionalId(lang),
    }),
    headers: f.header(),
  });

export const staffIdSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    headers: f.header(),
  });

export const createStaffSchema = (lang) =>
  z
    .object({
      body: z.strictObject({
        fullName: f.name(lang),
        email: f.email(lang),
        phone: f.optionalPhone(lang),
        password: f.password(lang),
        confirmPassword: f.password(lang),
        role: branchRoleSchema.optional(),
        geofenceEnabled: z.boolean().nullable().optional(),
        branchIds: z.array(f.mongoId(lang)).min(1, "Assign at least one branch"),
        permissions: permissionsSchema(lang),
      }),
      headers: f.header(),
    })
    .superRefine((d, ctx) =>
      f.matchFields({
        data: d.body,
        field: "password",
        match: "confirmPassword",
        ctx,
        lang,
      }),
    );

export const updateStaffSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      fullName: f.name(lang).optional(),
      email: f.email(lang).optional(),
      phone: f.optionalPhone(lang),
      role: branchRoleSchema.optional(),
      geofenceEnabled: z.boolean().nullable().optional(),
      branchIds: z.array(f.mongoId(lang)).min(1).optional(),
      permissions: permissionsSchema(lang),
    }),
    headers: f.header(),
  });

export const staffGeofenceSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      geofenceEnabled: z.boolean(),
    }),
    headers: f.header(),
  });

export const staffStatusSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({ status: z.enum(Object.values(UserStatusEnum)) }),
    headers: f.header(),
  });

export const resetStaffPasswordSchema = (lang) =>
  z
    .object({
      params: z.strictObject({ id: f.mongoId(lang) }),
      body: z.strictObject({
        newPassword: f.password(lang),
        confirmPassword: f.password(lang),
      }),
      headers: f.header(),
    })
    .superRefine((d, ctx) =>
      f.matchFields({
        data: d.body,
        field: "newPassword",
        match: "confirmPassword",
        ctx,
        lang,
      }),
    );
