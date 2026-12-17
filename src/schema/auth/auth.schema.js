import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import { LocaleCodeEnum, ThemeEnum } from "../../common/enum/index.js";

const optionalLocationBody = () =>
  z
    .strictObject({
      latitude: z.coerce.number().min(-90).max(90),
      longitude: z.coerce.number().min(-180).max(180),
      accuracy: z.coerce.number().min(0).optional(),
      timestamp: z.coerce.number().positive().optional(),
    })
    .optional();

export const loginSchema = (lang) =>
  z.object({
    body: z.strictObject({
      email: f.email(lang),
      password: f.loginPassword(lang),
      location: optionalLocationBody(),
    }),
    headers: f.header(),
  });

export const verifyOtpSchema = (lang) =>
  z.object({
    body: z.strictObject({
      challengeId: f.mongoId(lang),
      otp: f.otp(lang),
      location: optionalLocationBody(),
    }),
    headers: f.header(),
  });

export const verifyGeofenceSchema = (lang) =>
  z.object({
    body: z.strictObject({
      location: optionalLocationBody(),
      branchId: f.optionalId(lang),
    }),
    headers: f.header(),
  });

export const geofenceEventSchema = (lang) =>
  z.object({
    body: z.strictObject({
      eventType: z.enum([
        "permission_denied",
        "position_unavailable",
        "timeout",
        "unsupported",
        "low_accuracy",
      ]),
      reason: f.optionalText(200),
      branchId: f.optionalId(lang),
    }),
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
