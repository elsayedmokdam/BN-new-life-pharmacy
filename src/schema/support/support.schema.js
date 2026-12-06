import { z } from "zod";
import {
  SupportTicketCategoryEnum,
  SupportTicketPriorityEnum,
  SupportTicketStatusEnum,
} from "../../common/enum/index.js";
import { generalValidationFields as f } from "../../common/validation.js";

export const createSupportTicketSchema = () =>
  z.object({
    body: z.strictObject({
      subject: z.string().trim().min(3).max(200),
      category: z
        .enum(Object.values(SupportTicketCategoryEnum))
        .default(SupportTicketCategoryEnum.TECHNICAL),
      priority: z
        .enum(Object.values(SupportTicketPriorityEnum))
        .default(SupportTicketPriorityEnum.NORMAL),
      message: z.string().trim().min(5).max(4000),
    }),
    headers: f.header(),
  });

export const listSupportTicketsSchema = (lang) =>
  z.object({
    query: z.object({
      page: z.coerce.number().int().min(1).optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
      sort: z.string().optional(),
      status: z.enum(Object.values(SupportTicketStatusEnum)).optional(),
      category: z.enum(Object.values(SupportTicketCategoryEnum)).optional(),
      priority: z.enum(Object.values(SupportTicketPriorityEnum)).optional(),
      assignedAdminId: f.optionalId(lang),
      search: z.string().trim().max(120).optional(),
    }),
    headers: f.header(),
  });

export const ownerReplyTicketSchema = (lang) =>
  z.object({
    params: z.object({ id: f.mongoId(lang) }),
    body: z.strictObject({
      message: z.string().trim().min(1).max(4000),
    }),
    headers: f.header(),
  });

export const adminReplyTicketSchema = (lang) =>
  z.object({
    params: z.object({ id: f.mongoId(lang) }),
    body: z.strictObject({
      message: z.string().trim().min(1).max(4000),
      isInternal: z
        .union([z.boolean(), z.enum(["true", "false"])])
        .transform((v) => v === true || v === "true")
        .optional()
        .default(false),
      nextStatus: z.enum(Object.values(SupportTicketStatusEnum)).optional(),
    }),
    headers: f.header(),
  });

export const adminUpdateTicketSchema = (lang) =>
  z.object({
    params: z.object({ id: f.mongoId(lang) }),
    body: z.strictObject({
      status: z.enum(Object.values(SupportTicketStatusEnum)).optional(),
      priority: z.enum(Object.values(SupportTicketPriorityEnum)).optional(),
      assignedAdminId: z.union([f.mongoId(lang), z.null()]).optional(),
    }),
    headers: f.header(),
  });
