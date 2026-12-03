import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import { LocaleCodeEnum, ThemeEnum } from "../../common/enum/index.js";

export const loginSchema = (lang) =>
  z.object({
    body: z.strictObject({
      email: f.email(lang),
      password: f.loginPassword(lang),
    }),
    headers: f.header(),
  });

export const verifyOtpSchema = (lang) =>
  z.object({
    body: z.strictObject({ challengeId: f.mongoId(lang), otp: f.otp(lang) }),
    headers: f.header(),
  });

export const resendOtpSchema = (lang) =>
  z.object({
    body: z.strictObject({ challengeId: f.mongoId(lang) }),
    headers: f.header(),
  });

export const updateProfileSchema = (lang) =>
  z.object({
    body: z.strictObject({
      fullName: f.name(lang).optional(),
      phone: f.optionalPhone(lang),
      mfaEnabled: z.boolean().optional(),
      preferences: z
        .strictObject({
          language: z.enum(Object.values(LocaleCodeEnum)).optional(),
          theme: z.enum(Object.values(ThemeEnum)).optional(),
        })
        .optional(),
    }),
    headers: f.header(),
  });

export const changePasswordSchema = (lang) =>
  z
    .object({
      body: z.strictObject({
        currentPassword: f.loginPassword(lang),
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

export const forgotPasswordSchema = (lang) =>
  z.object({
    body: z.strictObject({ email: f.email(lang) }),
    headers: f.header(),
  });

export const verifyPasswordResetOtpSchema = (lang) =>
  z.object({
    body: z.strictObject({ challengeId: f.mongoId(lang), otp: f.otp(lang) }),
    headers: f.header(),
  });

export const resendPasswordResetOtpSchema = (lang) =>
  z.object({
    body: z.strictObject({ challengeId: f.mongoId(lang) }),
    headers: f.header(),
  });

export const resetPasswordSchema = (lang) =>
  z
    .object({
      body: z.strictObject({
        challengeId: f.mongoId(lang),
        resetToken: z.string().regex(/^[0-9a-f]{64}$/),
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
