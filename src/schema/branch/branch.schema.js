import { z } from "zod";
import {
  GEOFENCE_MAX_RADIUS_METERS,
  GEOFENCE_MIN_RADIUS_METERS,
} from "../../config.js";
import { generalValidationFields as f, tr } from "../../common/validation.js";
import { BranchStatusEnum } from "../../common/enum/index.js";
import { periodQuery } from "../common/common.schema.js";

const geofenceLocationSchema = (lang) =>
  z
    .strictObject({
      latitude: z.coerce
        .number(tr(lang, "Latitude must be a number", "خط العرض يجب أن يكون رقماً"))
        .min(-90, tr(lang, "Latitude must be between -90 and 90", "خط العرض يجب أن يكون بين -90 و 90"))
        .max(90, tr(lang, "Latitude must be between -90 and 90", "خط العرض يجب أن يكون بين -90 و 90")),
      longitude: z.coerce
        .number(tr(lang, "Longitude must be a number", "خط الطول يجب أن يكون رقماً"))
        .min(-180, tr(lang, "Longitude must be between -180 and 180", "خط الطول يجب أن يكون بين -180 و 180"))
        .max(180, tr(lang, "Longitude must be between -180 and 180", "خط الطول يجب أن يكون بين -180 و 180")),
    })
    .nullable()
    .optional();

const allowedRadiusSchema = (lang) =>
  z.coerce
    .number(tr(lang, "Allowed radius must be a number", "نطاق السماح يجب أن يكون رقماً"))
    .min(
      GEOFENCE_MIN_RADIUS_METERS,
      tr(
        lang,
        `Allowed radius must be at least ${GEOFENCE_MIN_RADIUS_METERS} meters`,
        `نطاق السماح يجب أن لا يقل عن ${GEOFENCE_MIN_RADIUS_METERS} متر`,
      ),
    )
    .max(
      GEOFENCE_MAX_RADIUS_METERS,
      tr(
        lang,
        `Allowed radius cannot exceed ${GEOFENCE_MAX_RADIUS_METERS} meters`,
        `نطاق السماح يجب أن لا يتجاوز ${GEOFENCE_MAX_RADIUS_METERS} متر`,
      ),
    )
    .optional();

export const listBranchesSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      status: z.enum(Object.values(BranchStatusEnum)).optional(),
    }),
    headers: f.header(),
  });

export const branchIdSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    headers: f.header(),
  });

export const createBranchSchema = (lang) =>
  z.object({
    body: z.strictObject({
      name: f.name(lang),
      address: z.string().trim().min(3).max(300),
      phone: f.phone(lang),
      receiptHeader: f.optionalText(300),
      receiptFooter: f.optionalText(300),
      location: geofenceLocationSchema(lang),
      allowedRadius: allowedRadiusSchema(lang),
      geofenceEnabled: z.boolean().optional(),
    }),
    headers: f.header(),
  });

export const updateBranchSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      name: f.name(lang).optional(),
      address: z.string().trim().min(3).max(300).optional(),
      phone: f.phone(lang).optional(),
      receiptHeader: f.optionalText(300),
      receiptFooter: f.optionalText(300),
      location: geofenceLocationSchema(lang),
      allowedRadius: allowedRadiusSchema(lang),
      geofenceEnabled: z.boolean().optional(),
    }),
    headers: f.header(),
  });

export const updateBranchGeofenceSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      location: geofenceLocationSchema(lang),
      allowedRadius: allowedRadiusSchema(lang),
      geofenceEnabled: z.boolean(),
    }),
    headers: f.header(),
  });

export const branchStatusSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({ status: z.enum(Object.values(BranchStatusEnum)) }),
    headers: f.header(),
  });

export const compareBranchesSchema = (lang) =>
  z.object({
    query: z.strictObject(periodQuery(lang)),
    headers: f.header(),
  });
