import { ActivityActionEnum } from "../../common/enum/index.js";
import { BadRequestException } from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { SettingModel } from "../../DB/models/index.js";
import {
  normalizeInternationalPhone,
  normalizeWhatsAppDigits,
} from "../customer/phone.util.js";
import { getPlatformSettings } from "./settings.service.js";

const DEFAULT_PLATFORM_CONTACT = {
  platformDisplayName: "New Life Pharmacy Platform",
  platformDisplayNameAr: "إدارة منصة نيو لايف للصيدليات",
  primaryPhone: null,
  primaryPhoneNormalized: null,
  primaryPhoneEnabled: true,
  secondaryPhone: null,
  secondaryPhoneNormalized: null,
  secondaryPhoneEnabled: true,
  whatsappNumber: null,
  whatsappDigits: null,
  whatsappEnabled: true,
  whatsappDefaultMessage:
    "Hello, I need assistance with my New Life Pharmacy account.",
  whatsappDefaultMessageAr:
    "مرحباً، أحتاج إلى مساعدة بخصوص حسابي في منصة نيو لايف للصيدليات.",
  supportEmail: null,
  supportEmailEnabled: true,
  salesContactName: null,
  salesPhone: null,
  salesEmail: null,
  salesWhatsapp: null,
  salesWhatsappDigits: null,
  salesContactEnabled: true,
  technicalSupportName: null,
  technicalSupportPhone: null,
  technicalSupportEmail: null,
  technicalSupportWhatsapp: null,
  technicalSupportWhatsappDigits: null,
  technicalSupportEnabled: true,
  workingHours: null,
  workingHoursAr: null,
  availabilityMessage: null,
  availabilityMessageAr: null,
  websiteUrl: null,
  websiteUrlEnabled: true,
  supportUrl: null,
  supportUrlEnabled: true,
  welcomeMessage: null,
  welcomeMessageAr: null,
  showOnSignInPage: true,
};

const safeHrefTel = (normalized) => (normalized ? `tel:${normalized}` : null);
const safeHrefMail = (email) => (email ? `mailto:${email}` : null);
const safeHrefWhatsapp = (digits, text) => {
  if (!digits) return null;
  const query = text ? `?text=${encodeURIComponent(text)}` : "";
  return `https://wa.me/${digits}${query}`;
};

export const buildAdminPlatformContactDto = (settingsDoc) => {
  const raw = settingsDoc?.platformContact || {};
  return {
    ...DEFAULT_PLATFORM_CONTACT,
    ...raw,
  };
};

/**
 * Strictly public-only contact projection for Owners, Staff, and optionally Sign-In page.
 * Never exposes internal platform configuration (grace days, global toggles, updatedBy, etc.).
 */
export const buildPublicPlatformContactDto = (
  settingsDoc,
  { forSignIn = false } = {},
) => {
  const cfg = buildAdminPlatformContactDto(settingsDoc);

  if (forSignIn && cfg.showOnSignInPage === false) {
    return {
      platformDisplayName: cfg.platformDisplayName,
      platformDisplayNameAr: cfg.platformDisplayNameAr,
      showOnSignInPage: false,
      hasAnyChannel: false,
      channels: {},
    };
  }

  const channels = {};

  if (cfg.primaryPhoneEnabled && cfg.primaryPhone) {
    const normalized =
      cfg.primaryPhoneNormalized || normalizeInternationalPhone(cfg.primaryPhone);
    channels.primaryPhone = {
      value: cfg.primaryPhone,
      normalized,
      href: safeHrefTel(normalized || cfg.primaryPhone),
    };
  }

  if (cfg.secondaryPhoneEnabled && cfg.secondaryPhone) {
    const normalized =
      cfg.secondaryPhoneNormalized ||
      normalizeInternationalPhone(cfg.secondaryPhone);
    channels.secondaryPhone = {
      value: cfg.secondaryPhone,
      normalized,
      href: safeHrefTel(normalized || cfg.secondaryPhone),
    };
  }

  if (cfg.whatsappEnabled && cfg.whatsappNumber) {
    const digits =
      cfg.whatsappDigits || normalizeWhatsAppDigits(cfg.whatsappNumber);
    if (digits) {
      channels.whatsapp = {
        value: cfg.whatsappNumber,
        digits,
        defaultMessage: cfg.whatsappDefaultMessage,
        defaultMessageAr: cfg.whatsappDefaultMessageAr,
        href: safeHrefWhatsapp(digits, cfg.whatsappDefaultMessage),
        hrefAr: safeHrefWhatsapp(digits, cfg.whatsappDefaultMessageAr),
      };
    }
  }

  if (cfg.supportEmailEnabled && cfg.supportEmail) {
    channels.supportEmail = {
      value: cfg.supportEmail,
      href: safeHrefMail(cfg.supportEmail),
    };
  }

  if (
    cfg.salesContactEnabled &&
    (cfg.salesPhone || cfg.salesEmail || cfg.salesWhatsapp)
  ) {
    const phoneNorm = cfg.salesPhone
      ? normalizeInternationalPhone(cfg.salesPhone)
      : null;
    const waDigits =
      cfg.salesWhatsappDigits ||
      (cfg.salesWhatsapp ? normalizeWhatsAppDigits(cfg.salesWhatsapp) : null);
    channels.sales = {
      name: cfg.salesContactName || null,
      phone: cfg.salesPhone || null,
      phoneHref: safeHrefTel(phoneNorm || cfg.salesPhone),
      email: cfg.salesEmail || null,
      emailHref: safeHrefMail(cfg.salesEmail),
      whatsapp: cfg.salesWhatsapp || null,
      whatsappDigits: waDigits,
      whatsappHref: safeHrefWhatsapp(waDigits, cfg.whatsappDefaultMessage),
    };
  }

  if (
    cfg.technicalSupportEnabled &&
    (cfg.technicalSupportPhone ||
      cfg.technicalSupportEmail ||
      cfg.technicalSupportWhatsapp)
  ) {
    const phoneNorm = cfg.technicalSupportPhone
      ? normalizeInternationalPhone(cfg.technicalSupportPhone)
      : null;
    const waDigits =
      cfg.technicalSupportWhatsappDigits ||
      (cfg.technicalSupportWhatsapp
        ? normalizeWhatsAppDigits(cfg.technicalSupportWhatsapp)
        : null);
    channels.technicalSupport = {
      name: cfg.technicalSupportName || null,
      phone: cfg.technicalSupportPhone || null,
      phoneHref: safeHrefTel(phoneNorm || cfg.technicalSupportPhone),
      email: cfg.technicalSupportEmail || null,
      emailHref: safeHrefMail(cfg.technicalSupportEmail),
      whatsapp: cfg.technicalSupportWhatsapp || null,
      whatsappDigits: waDigits,
      whatsappHref: safeHrefWhatsapp(waDigits, cfg.whatsappDefaultMessage),
    };
  }

  if (cfg.websiteUrlEnabled && cfg.websiteUrl) {
    channels.website = {
      value: cfg.websiteUrl,
      href: cfg.websiteUrl,
    };
  }

  if (cfg.supportUrlEnabled && cfg.supportUrl) {
    channels.supportUrl = {
      value: cfg.supportUrl,
      href: cfg.supportUrl,
    };
  }

  return {
    platformDisplayName: cfg.platformDisplayName,
    platformDisplayNameAr: cfg.platformDisplayNameAr,
    workingHours: cfg.workingHours || null,
    workingHoursAr: cfg.workingHoursAr || null,
    availabilityMessage: cfg.availabilityMessage || null,
    availabilityMessageAr: cfg.availabilityMessageAr || null,
    welcomeMessage: cfg.welcomeMessage || null,
    welcomeMessageAr: cfg.welcomeMessageAr || null,
    showOnSignInPage: cfg.showOnSignInPage !== false,
    hasAnyChannel: Object.keys(channels).length > 0,
    channels,
  };
};

export const normalizePlatformContactPatch = (patch) => {
  const out = { ...patch };

  const normalizePhoneField = (rawKey, normKey) => {
    if (!(rawKey in patch)) return;
    const raw = patch[rawKey];
    if (!raw) {
      out[rawKey] = null;
      out[normKey] = null;
      return;
    }
    const normalized = normalizeInternationalPhone(raw);
    if (!normalized) {
      throw BadRequestException({
        message: `Invalid international phone number for ${rawKey}`,
        issues: { [rawKey]: "Must be a valid Egyptian or international phone number (7–15 digits)" },
      });
    }
    out[normKey] = normalized;
  };

  const normalizeWhatsappField = (rawKey, digitsKey) => {
    if (!(rawKey in patch)) return;
    const raw = patch[rawKey];
    if (!raw) {
      out[rawKey] = null;
      out[digitsKey] = null;
      return;
    }
    const digits = normalizeWhatsAppDigits(raw);
    if (!digits) {
      throw BadRequestException({
        message: `Invalid WhatsApp number for ${rawKey}`,
        issues: { [rawKey]: "Must be a valid international WhatsApp number (8–15 digits)" },
      });
    }
    out[digitsKey] = digits;
  };

  normalizePhoneField("primaryPhone", "primaryPhoneNormalized");
  normalizePhoneField("secondaryPhone", "secondaryPhoneNormalized");
  normalizeWhatsappField("whatsappNumber", "whatsappDigits");
  normalizeWhatsappField("salesWhatsapp", "salesWhatsappDigits");
  normalizeWhatsappField("technicalSupportWhatsapp", "technicalSupportWhatsappDigits");

  if ("salesPhone" in patch && patch.salesPhone) {
    if (!normalizeInternationalPhone(patch.salesPhone)) {
      throw BadRequestException({
        message: "Invalid sales phone number",
        issues: { salesPhone: "Must be a valid phone number" },
      });
    }
  }
  if ("technicalSupportPhone" in patch && patch.technicalSupportPhone) {
    if (!normalizeInternationalPhone(patch.technicalSupportPhone)) {
      throw BadRequestException({
        message: "Invalid technical support phone number",
        issues: { technicalSupportPhone: "Must be a valid phone number" },
      });
    }
  }

  return out;
};

export const getPublicPlatformContact = async ({ forSignIn = false } = {}) => {
  const settings = await getPlatformSettings();
  return buildPublicPlatformContactDto(settings, { forSignIn });
};

export const getAdminPlatformContact = async () => {
  const settings = await getPlatformSettings();
  const adminDto = buildAdminPlatformContactDto(settings);
  return {
    ...adminDto,
    publicPreview: buildPublicPlatformContactDto(settings),
  };
};

export const updatePlatformContact = async (input, actor, ip) => {
  const beforeDoc = await getPlatformSettings();
  const beforeContact = buildAdminPlatformContactDto(beforeDoc);
  const normalizedPatch = normalizePlatformContactPatch(input);

  const setPayload = { updatedBy: actor._id };
  for (const [key, value] of Object.entries(normalizedPatch)) {
    if (value !== undefined) {
      setPayload[`platformContact.${key}`] = value;
    }
  }

  const updatedDoc = await SettingModel.findOneAndUpdate(
    { scope: "platform", ownerId: null },
    { $set: setPayload },
    { new: true },
  ).lean();

  await logActivity({
    userId: actor._id,
    action: ActivityActionEnum.PLATFORM_CONTACT_UPDATED,
    entityType: "platform_contact",
    entityId: updatedDoc?._id,
    oldValues: beforeContact,
    newValues: normalizedPatch,
    ip,
  });

  const adminDto = buildAdminPlatformContactDto(updatedDoc);
  return {
    ...adminDto,
    publicPreview: buildPublicPlatformContactDto(updatedDoc),
  };
};
