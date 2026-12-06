import { z } from "zod";
import {
  PreferredContactMethodEnum,
  UpgradeRequestStatusEnum,
} from "../../common/enum/index.js";
import { generalValidationFields as f } from "../../common/validation.js";

export const createUpgradeRequestSchema = (lang) =>
  z.object({
    body: z.strictObject({
      requestedPlanId: f.mongoId(lang),
      requestedDurationDays: z.coerce.number().int().min(1).max(1095).optional(),
      preferredContactMethod: z.enum(Object.values(PreferredContactMethodEnum)),
      preferredContactValue: z.string().trim().max(140).optional(),
      preferredContactTime: z.string().trim().max(160).optional(),
      ownerMessage: z.string().trim().max(1500).optional(),
    }),
    headers: f.header(),
  });

export const listUpgradeRequestsSchema = (lang) =>
  z.object({
    query: z.object({
      page: z.coerce.number().int().min(1).optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
      sort: z.string().optional(),
      status: z.enum(Object.values(UpgradeRequestStatusEnum)).optional(),
      requestedPlanId: f.optionalId(lang),
      assignedAdminId: f.optionalId(lang),
      search: z.string().trim().max(120).optional(),
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
    }),
    headers: f.header(),
  });

export const updateUpgradeRequestSchema = (lang) =>
  z.object({
    params: z.object({ id: f.mongoId(lang) }),
    body: z.strictObject({
      status: z.enum(Object.values(UpgradeRequestStatusEnum)).optional(),
      assignedAdminId: z.union([f.mongoId(lang), z.null()]).optional(),
      internalNote: z.string().trim().min(1).max(1500).optional(),
      ownerVisibleNote: z.string().trim().max(1000).nullable().optional(),
    }),
    headers: f.header(),
  });

export const cancelUpgradeRequestSchema = (lang) =>
  z.object({
    params: z.object({ id: f.mongoId(lang) }),
    body: z
      .strictObject({
        reason: z.string().trim().max(500).optional(),
      })
      .optional(),
    headers: f.header(),
  });

export const fulfillUpgradeRequestSchema = (lang) =>
  z.object({
    params: z.object({ id: f.mongoId(lang) }),
    body: z.strictObject({
      planId: f.optionalId(lang),
      startsAt: f.optionalDate(lang),
      amountMinor: f.minor(lang),
      collectedAt: f.optionalDate(lang),
      referenceNote: z.string().trim().max(500).optional(),
      ownerVisibleNote: z.string().trim().max(1000).optional(),
    }),
    headers: f.header(),
  });
