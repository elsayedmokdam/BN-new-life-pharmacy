import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import { UserStatusEnum } from "../../common/enum/index.js";

export const listOwnersSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      status: z.enum(Object.values(UserStatusEnum)).optional(),
    }),
    headers: f.header(),
  });

export const ownerIdSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    headers: f.header(),
  });

export const createOwnerSchema = (lang) =>
  z
    .object({
      body: z.strictObject({
        fullName: f.name(lang),
        email: f.email(lang),
        phone: f.optionalPhone(lang),
        password: f.password(lang),
        confirmPassword: f.password(lang),
        businessName: f.optionalText(120),
        planId: f.optionalId(lang),
        cashCollectedMinor: f.optionalMinor(lang, { min: 1, name: "Cash amount" }),
        paymentMethod: f.cashPaymentMethod(lang).optional(),
        referenceNote: f.optionalText(500),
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

export const updateOwnerSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      fullName: f.name(lang).optional(),
      email: f.email(lang).optional(),
      phone: f.optionalPhone(lang),
    }),
    headers: f.header(),
  });

export const ownerStatusSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({ status: z.enum(Object.values(UserStatusEnum)) }),
    headers: f.header(),
  });
