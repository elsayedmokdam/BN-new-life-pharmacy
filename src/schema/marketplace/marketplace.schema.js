import { z } from "zod";
import {
  MarketplaceCategoryEnum,
  MarketplaceConditionEnum,
  MarketplaceContactMethodEnum,
  MarketplaceListingStatusEnum,
  MarketplacePriceBasisEnum,
  MarketplacePriceTypeEnum,
} from "../../common/enum/index.js";
import { generalValidationFields as f } from "../../common/validation.js";

const categoryEnum = z.enum(Object.values(MarketplaceCategoryEnum));
const priceTypeEnum = z.enum(Object.values(MarketplacePriceTypeEnum));
const priceBasisEnum = z.enum(Object.values(MarketplacePriceBasisEnum));
const conditionEnum = z.enum(Object.values(MarketplaceConditionEnum));
const statusEnum = z.enum(Object.values(MarketplaceListingStatusEnum));
const contactMethodEnum = z.enum(Object.values(MarketplaceContactMethodEnum));

const objectIdRegex = /^[0-9a-fA-F]{24}$/;

const optionalNullableMinor = z
  .union([
    z.coerce.number().int().min(0).max(1_000_000_000_00),
    z.literal("").transform(() => null),
    z.null(),
  ])
  .optional();

const optionalNullableQuantity = z
  .union([
    z.coerce.number().min(0).max(1_000_000_000),
    z.literal("").transform(() => null),
    z.null(),
  ])
  .optional();

const optionalNullableDate = z
  .union([
    z.literal("").transform(() => null),
    z.null(),
    z
      .string()
      .trim()
      .refine((v) => !Number.isNaN(Date.parse(v)), "Invalid date format")
      .transform((v) => new Date(v)),
    z.date(),
  ])
  .optional();

const contactMethodsFromForm = z
  .union([
    z.array(contactMethodEnum),
    z.string().transform((raw) => {
      const trimmed = raw.trim();
      if (!trimmed) return [];
      try {
        const parsed = JSON.parse(trimmed);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return trimmed
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean);
      }
    }),
  ])
  .pipe(z.array(contactMethodEnum).max(3))
  .optional();

const objectIdArrayFromForm = z
  .union([
    z.array(z.string().regex(objectIdRegex)),
    z.string().transform((raw) => {
      const trimmed = raw.trim();
      if (!trimmed) return [];
      try {
        const parsed = JSON.parse(trimmed);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return trimmed
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean);
      }
    }),
  ])
  .pipe(z.array(z.string().regex(objectIdRegex)).max(5))
  .optional();

const optionalPhoneString = z
  .union([
    z.literal(""),
    z
      .string()
      .trim()
      .min(6, "Phone number is too short")
      .max(30, "Phone number is too long")
      .regex(/^[+0-9()\-\s]+$/, "Invalid phone number characters"),
  ])
  .optional();

const createOrUpdateBaseFields = {
  title: z.string().trim().min(3).max(160),
  category: categoryEnum,
  description: z.string().trim().min(10).max(4000),
  productName: z.string().trim().max(160).optional().default(""),
  brandOrManufacturer: z.string().trim().max(140).optional().default(""),
  quantity: optionalNullableQuantity,
  unitOfMeasurement: z.string().trim().max(60).optional().default(""),
  priceType: priceTypeEnum.optional().default(MarketplacePriceTypeEnum.FIXED),
  priceBasis: priceBasisEnum
    .optional()
    .default(MarketplacePriceBasisEnum.PER_UNIT),
  priceMinor: optionalNullableMinor,
  currency: z.string().trim().min(3).max(10).optional(),
  expiresAt: optionalNullableDate,
  condition: conditionEnum
    .optional()
    .default(MarketplaceConditionEnum.NOT_APPLICABLE),
  cityOrGovernorate: z.string().trim().max(120).optional().default(""),
  // Optional listing-specific overrides for contact info (never required if owner profile already has them)
  sellerPhone: optionalPhoneString,
  sellerWhatsapp: optionalPhoneString,
  additionalContact: z.string().trim().max(300).optional().default(""),
  preferredContactMethods: contactMethodsFromForm,
  status: z
    .enum([
      MarketplaceListingStatusEnum.DRAFT,
      MarketplaceListingStatusEnum.PUBLISHED,
    ])
    .optional()
    .default(MarketplaceListingStatusEnum.PUBLISHED),
};

export const createMarketplaceListingSchema = () =>
  z.object({
    body: z.strictObject(createOrUpdateBaseFields),
    headers: f.header(),
  });

export const updateMarketplaceListingSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      title: z.string().trim().min(3).max(160).optional(),
      category: categoryEnum.optional(),
      description: z.string().trim().min(10).max(4000).optional(),
      productName: z.string().trim().max(160).optional(),
      brandOrManufacturer: z.string().trim().max(140).optional(),
      quantity: optionalNullableQuantity,
      unitOfMeasurement: z.string().trim().max(60).optional(),
      priceType: priceTypeEnum.optional(),
      priceBasis: priceBasisEnum.optional(),
      priceMinor: optionalNullableMinor,
      currency: z.string().trim().min(3).max(10).optional(),
      expiresAt: optionalNullableDate,
      condition: conditionEnum.optional(),
      cityOrGovernorate: z.string().trim().max(120).optional(),
      sellerPhone: optionalPhoneString,
      sellerWhatsapp: optionalPhoneString,
      additionalContact: z.string().trim().max(300).optional(),
      preferredContactMethods: contactMethodsFromForm,
      keepImageFileIds: objectIdArrayFromForm,
    }),
    headers: f.header(),
  });

export const updateMarketplaceListingStatusSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      status: z.enum([
        MarketplaceListingStatusEnum.DRAFT,
        MarketplaceListingStatusEnum.PUBLISHED,
        MarketplaceListingStatusEnum.SOLD,
        MarketplaceListingStatusEnum.UNAVAILABLE,
      ]),
      // Optional new expiry date when reactivating an expired listing (or null to clear)
      expiresAt: optionalNullableDate,
    }),
    headers: f.header(),
  });

export const listMarketplaceFeedSchema = () =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      category: categoryEnum.optional(),
      location: z.string().trim().max(120).optional(),
      priceType: priceTypeEnum.optional(),
      condition: conditionEnum.optional(),
      minPriceMinor: z.coerce.number().int().min(0).optional(),
      maxPriceMinor: z.coerce.number().int().min(0).optional(),
      // Defaults to "available" (published & non-expired). Never returns other owners' drafts.
      status: z
        .enum([
          "available",
          "all",
          MarketplaceListingStatusEnum.PUBLISHED,
          MarketplaceListingStatusEnum.SOLD,
          MarketplaceListingStatusEnum.UNAVAILABLE,
          MarketplaceListingStatusEnum.EXPIRED,
        ])
        .optional()
        .default("available"),
      excludeMine: z.enum(["true", "false"]).optional(),
      sort: z
        .enum(["newest", "oldest", "price_asc", "price_desc"])
        .optional()
        .default("newest"),
    }),
    headers: f.header(),
  });

export const listMyMarketplaceListingsSchema = () =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      category: categoryEnum.optional(),
      status: z
        .enum(["all", ...Object.values(MarketplaceListingStatusEnum)])
        .optional()
        .default("all"),
      sort: z
        .enum(["newest", "oldest", "price_asc", "price_desc"])
        .optional()
        .default("newest"),
    }),
    headers: f.header(),
  });
