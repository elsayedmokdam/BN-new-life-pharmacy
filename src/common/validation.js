import { z } from "zod";
import mongoose from "mongoose";
import { LanguageEnum, PaymentMethodEnum } from "./enum/index.js";

const isAr = (lang) => lang === LanguageEnum.AR;
export const tr = (lang, en, ar) => (isAr(lang) ? ar : en);

export const emptyToUndef = (v) => (v === "" || v === null ? undefined : v);

export const generalValidationFields = {
  name: (lang) =>
    z
      .string(tr(lang, "Name is required", "الاسم مطلوب"))
      .trim()
      .min(
        2,
        tr(
          lang,
          "Name must be at least 2 characters",
          "الاسم يجب أن لا يقل عن حرفين",
        ),
      )
      .max(
        100,
        tr(
          lang,
          "Name must not exceed 100 characters",
          "الاسم يجب أن لا يتجاوز 100 حرف",
        ),
      ),

  email: (lang) =>
    z
      .email(
        tr(lang, "Only valid email is allowed.", "البريد الإلكتروني غير صحيح"),
      )
      .trim()
      .toLowerCase(),

  password: (lang) =>
    z
      .string(tr(lang, "Password is required", "كلمة المرور مطلوبة"))
      .min(
        8,
        tr(
          lang,
          "Password must be at least 8 characters.",
          "كلمة المرور يجب أن لا تقل عن 8 أحرف",
        ),
      )
      .max(
        64,
        tr(
          lang,
          "Password must not exceed 64 characters.",
          "كلمة المرور يجب أن لا تتجاوز 64 حرفاً",
        ),
      )
      .regex(
        /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).+$/,
        tr(
          lang,
          "Password must contain an uppercase letter, a lowercase letter, a number and a special character.",
          "كلمة المرور يجب أن تحتوي على حرف كبير وحرف صغير ورقم ورمز خاص",
        ),
      ),

  loginPassword: (lang) =>
    z
      .string(tr(lang, "Password is required", "كلمة المرور مطلوبة"))
      .min(1)
      .max(128),

  phone: (lang) =>
    z
      .string(tr(lang, "Phone number is required", "رقم الهاتف مطلوب"))
      .trim()
      .regex(
        /^\+?[0-9]{8,15}$/,
        tr(
          lang,
          "Enter a valid phone number (8-15 digits)",
          "من فضلك أدخل رقم هاتف صحيح (8-15 رقماً)",
        ),
      ),

  optionalPhone: (lang) =>
    z.preprocess(emptyToUndef, generalValidationFields.phone(lang).optional()),

  otp: (lang) =>
    z
      .string()
      .regex(
        /^[0-9]{6}$/,
        tr(lang, "Only valid 6-digit OTP is allowed.", "من فضلك أدخل رمز تحقق صحيح من 6 أرقام"),
      ),

  mongoId: (lang) =>
    z
      .string(tr(lang, "ID is required", "المعرف مطلوب"))
      .refine(
        (v) => mongoose.Types.ObjectId.isValid(v) && String(v).length === 24,
        {
          message: tr(lang, "Invalid ID format", "صيغة المعرف غير صالحة"),
        },
      ),

  optionalId: (lang) =>
    z.preprocess(
      emptyToUndef,
      generalValidationFields.mongoId(lang).optional(),
    ),

  barcode: (lang) =>
    z
      .string(tr(lang, "Barcode is required", "الباركود مطلوب"))
      .trim()
      .min(3, tr(lang, "Barcode must be at least 3 characters", "الباركود يجب أن لا يقل عن 3 أحرف"))
      .max(64, tr(lang, "Barcode is too long", "الباركود طويل جداً")),

  optionalBarcode: (lang) =>
    z.preprocess(emptyToUndef, generalValidationFields.barcode(lang).optional()),

  /** Raw scanner input (supports both 1D barcodes and 2D GS1 DataMatrix strings up to 256 chars). */
  scannedBarcode: (lang) =>
    z
      .string(tr(lang, "Barcode is required", "الباركود مطلوب"))
      .trim()
      .min(3, tr(lang, "Barcode must be at least 3 characters", "الباركود يجب أن لا يقل عن 3 أحرف"))
      .max(256, tr(lang, "Scanned barcode is too long", "الباركود الممسوح طويل جداً")),

  optionalScannedBarcode: (lang) =>
    z.preprocess(
      emptyToUndef,
      generalValidationFields.scannedBarcode(lang).optional(),
    ),

  /** Integer amount in minor units (piasters). */
  minor: (lang, { min = 0, name = "Amount" } = {}) =>
    z.coerce
      .number(tr(lang, `${name} must be a number`, "القيمة يجب أن تكون رقماً"))
      .int(
        tr(
          lang,
          `${name} must be an integer in minor units`,
          "القيمة يجب أن تكون عدداً صحيحاً بالوحدات الصغرى",
        ),
      )
      .min(
        min,
        tr(
          lang,
          `${name} must be at least ${min}`,
          `القيمة يجب أن لا تقل عن ${min}`,
        ),
      )
      .max(Math.floor(Number.MAX_SAFE_INTEGER / 1000)),

  optionalMinor: (lang, opts) =>
    z.preprocess(
      emptyToUndef,
      generalValidationFields.minor(lang, opts).optional(),
    ),

  positiveInt: (lang, { max = 1_000_000, name = "Quantity" } = {}) =>
    z.coerce
      .number(tr(lang, `${name} must be a number`, "الكمية يجب أن تكون رقماً"))
      .int(tr(lang, `${name} must be a whole number`, "الكمية يجب أن تكون عدداً صحيحاً"))
      .min(1, tr(lang, `${name} must be at least 1`, "الكمية يجب أن تكون 1 على الأقل"))
      .max(max),

  nonNegInt: (lang, { max = 1_000_000, name = "Value" } = {}) =>
    z.coerce
      .number(tr(lang, `${name} must be a number`, "القيمة يجب أن تكون رقماً"))
      .int(tr(lang, `${name} must be a whole number`, "القيمة يجب أن تكون عدداً صحيحاً"))
      .min(0, tr(lang, `${name} cannot be negative`, "القيمة لا يمكن أن تكون سالبة"))
      .max(max),

  /** Percentage in basis points (250 = 2.50%) */
  rateBps: (lang) =>
    z.coerce
      .number()
      .int(
        tr(
          lang,
          "Rate must be an integer number of basis points",
          "النسبة غير صحيحة",
        ),
      )
      .min(0)
      .max(
        10000,
        tr(lang, "Rate cannot exceed 100%", "النسبة لا يمكن أن تتجاوز 100%"),
      ),

  /** Strict Cash-Only Payment Method (used for Platform Owner Subscriptions) */
  cashPaymentMethod: (lang) =>
    z
      .literal(PaymentMethodEnum.CASH, {
        message: tr(
          lang,
          "Only cash payments are supported for subscriptions.",
          "الدفع النقدي (كاش) فقط هو المسموح به للاشتراكات.",
        ),
      })
      .default(PaymentMethodEnum.CASH),

  /** Manually recorded payment methods for sales, returns, and customer collections */
  paymentMethod: (lang) =>
    z
      .enum(Object.values(PaymentMethodEnum), {
        message: tr(
          lang,
          "Payment method must be cash, wallet, bank_transfer, or visa",
          "طريقة الدفع يجب أن تكون نقدي أو محفظة أو تحويل بنكي أو فيزا",
        ),
      })
      .default(PaymentMethodEnum.CASH),

  date: (lang) =>
    z
      .string()
      .regex(
        /^\d{4}-\d{2}-\d{2}$/,
        tr(
          lang,
          "Date must be YYYY-MM-DD",
          "التاريخ يجب أن يكون بصيغة YYYY-MM-DD",
        ),
      ),

  optionalDate: (lang) =>
    z.preprocess(emptyToUndef, generalValidationFields.date(lang).optional()),

  optionalText: (max = 500) =>
    z.preprocess(emptyToUndef, z.string().trim().max(max).optional()),

  header: () =>
    z.looseObject({
      "accept-language": z.union([z.literal("0"), z.literal("1")]).optional(),
    }),

  pagination: {
    page: z.string().optional(),
    limit: z.string().optional(),
    sort: z.string().optional(),
    search: z.string().max(120).optional(),
  },

  matchFields: ({ data, field, match, ctx, lang }) => {
    if (data[field] !== data[match]) {
      ctx.addIssue({
        code: "custom",
        path: [match],
        message: tr(lang, "Passwords do not match", "كلمة المرور غير متطابقة"),
      });
    }
  },
};
