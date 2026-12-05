import { existsSync } from "node:fs";
import { readFile, unlink } from "node:fs/promises";
import {
  ActivityActionEnum,
  FileCategoryEnum,
} from "../../common/enum/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import { validateLogoImage } from "../../common/utils/imageDimensions.util.js";
import { FileModel, SettingModel } from "../../DB/models/index.js";
import {
  resolvePrivateFilePath,
  savePrivateFile,
} from "../../middleware/uploadFiles.middleware.js";
import { getTenantSettings } from "./settings.service.js";

export const PLATFORM_BRAND_NAME = "New Life Pharmacy";

/**
 * Pure DTO builder for Tenant Pharmacy Profile & Branding.
 * Preserves legacy `businessName` / `businessPhone` / `businessAddress` aliases
 * while exposing canonical `displayName`, `primaryPhone`, `email`, `address`, `logoUrl`, etc.
 * Optionally layers branch-level details without mutating tenant-wide branding.
 */
export const buildPharmacyProfileDto = (settings = {}, { branch = null } = {}) => {
  const displayName =
    String(settings?.businessName ?? "").trim() || PLATFORM_BRAND_NAME;
  const logoFileId = settings?.logoFileId ? String(settings.logoFileId) : null;
  const versionTs = settings?.logoUpdatedAt
    ? new Date(settings.logoUpdatedAt).getTime()
    : null;
  const logoUrl = logoFileId
    ? `/api/files/${logoFileId}${versionTs ? `?v=${versionTs}` : ""}`
    : null;

  const primaryPhone = settings?.businessPhone?.trim() || null;
  const address = settings?.businessAddress?.trim() || null;
  const receiptHeader = settings?.receiptHeader?.trim() || null;
  const receiptFooter = settings?.receiptFooter?.trim() || null;

  const dto = {
    displayName,
    businessName: displayName,
    commercialName: settings?.commercialName?.trim() || null,
    primaryPhone,
    businessPhone: primaryPhone,
    alternativePhone: settings?.alternativePhone?.trim() || null,
    email: settings?.businessEmail?.trim() || null,
    businessEmail: settings?.businessEmail?.trim() || null,
    address,
    businessAddress: address,
    taxRegistrationNumber: settings?.taxRegistrationNumber?.trim() || null,
    commercialRegistrationNumber:
      settings?.commercialRegistrationNumber?.trim() || null,
    website: settings?.website?.trim() || null,
    socialLinks: {
      facebook: settings?.socialLinks?.facebook?.trim() || null,
      instagram: settings?.socialLinks?.instagram?.trim() || null,
      whatsapp: settings?.socialLinks?.whatsapp?.trim() || null,
    },
    receiptHeader,
    receiptFooter,
    additionalNotes: settings?.additionalNotes?.trim() || null,
    currency: settings?.currency || "EGP",
    timezone: settings?.timezone || "Africa/Cairo",
    weekStartDay: settings?.weekStartDay ?? 6,
    defaultLanguage: settings?.defaultLanguage || "ar",
    defaultTheme: settings?.defaultTheme || "system",
    shiftLateGraceMinutes: settings?.shiftLateGraceMinutes ?? 15,
    logoFileId,
    logoUrl,
    logoUpdatedAt: settings?.logoUpdatedAt ?? null,
  };

  if (branch) {
    const branchName = branch.name?.trim() || null;
    const branchPhone = branch.phone?.trim() || null;
    const branchAddress = branch.address?.trim() || null;
    const branchHeader = branch.receiptHeader?.trim() || null;
    const branchFooter = branch.receiptFooter?.trim() || null;
    dto.branch = {
      _id: branch._id ? String(branch._id) : null,
      name: branchName,
      phone: branchPhone,
      address: branchAddress,
      receiptHeader: branchHeader,
      receiptFooter: branchFooter,
    };
    dto.effectivePhone = branchPhone || primaryPhone;
    dto.effectiveAddress = branchAddress || address;
    dto.effectiveReceiptHeader = branchHeader || receiptHeader;
    dto.effectiveReceiptFooter = branchFooter || receiptFooter;
  } else {
    dto.branch = null;
    dto.effectivePhone = primaryPhone;
    dto.effectiveAddress = address;
    dto.effectiveReceiptHeader = receiptHeader;
    dto.effectiveReceiptFooter = receiptFooter;
  }

  return dto;
};

/**
 * Safely loads the tenant's private logo image buffer from storage (verifying tenant ownership).
 * Returns `null` cleanly if not configured, cross-tenant, or missing on disk (never crashes PDFs!).
 */
export const loadTenantLogoBuffer = async (ownerId, logoFileId) => {
  if (!ownerId || !logoFileId) return null;
  try {
    const fileDoc = await FileModel.findOne({
      _id: logoFileId,
      ownerId,
      category: FileCategoryEnum.PHARMACY_LOGO,
    }).lean();
    if (!fileDoc) return null;
    const fullPath = resolvePrivateFilePath(fileDoc);
    if (!existsSync(fullPath)) return null;
    const buffer = await readFile(fullPath);
    return {
      buffer,
      mimeType: fileDoc.mimeType,
      ext: fileDoc.mimeType === "image/png" ? "png" : "jpeg",
    };
  } catch {
    return null;
  }
};

/**
 * Single authoritative tenant branding resolver used across /auth/me, /settings/profile,
 * PDFs, receipts, Excel exports, and notifications.
 */
export const resolveTenantBranding = async (
  ownerId,
  { includeLogoBuffer = false, branch = null, session = null } = {},
) => {
  const settings = await getTenantSettings(ownerId, { session });
  const dto = buildPharmacyProfileDto(settings, { branch });
  if (includeLogoBuffer && dto.logoFileId) {
    const logoAsset = await loadTenantLogoBuffer(ownerId, dto.logoFileId);
    return {
      ...dto,
      logoBuffer: logoAsset?.buffer ?? null,
      logoMimeType: logoAsset?.mimeType ?? null,
      logoExt: logoAsset?.ext ?? null,
    };
  }
  return {
    ...dto,
    logoBuffer: null,
    logoMimeType: null,
    logoExt: null,
  };
};

export const updatePharmacyProfile = async (input, user, ip) => {
  const before = await getTenantSettings(user.ownerId);

  const patch = {
    updatedBy: user._id,
  };
  const resolvedName = (input.displayName ?? input.businessName)?.trim();
  if (resolvedName) patch.businessName = resolvedName;

  if (input.commercialName !== undefined) patch.commercialName = input.commercialName;
  if (input.primaryPhone !== undefined || input.businessPhone !== undefined) {
    patch.businessPhone = input.primaryPhone ?? input.businessPhone ?? "";
  }
  if (input.alternativePhone !== undefined) {
    patch.alternativePhone = input.alternativePhone;
  }
  if (input.email !== undefined || input.businessEmail !== undefined) {
    patch.businessEmail = input.email ?? input.businessEmail;
  }
  if (input.address !== undefined || input.businessAddress !== undefined) {
    patch.businessAddress = input.address ?? input.businessAddress ?? "";
  }
  if (input.taxRegistrationNumber !== undefined) {
    patch.taxRegistrationNumber = input.taxRegistrationNumber;
  }
  if (input.commercialRegistrationNumber !== undefined) {
    patch.commercialRegistrationNumber = input.commercialRegistrationNumber;
  }
  if (input.website !== undefined) patch.website = input.website;
  if (input.socialLinks !== undefined) {
    patch.socialLinks = {
      facebook: input.socialLinks.facebook ?? before.socialLinks?.facebook ?? null,
      instagram: input.socialLinks.instagram ?? before.socialLinks?.instagram ?? null,
      whatsapp: input.socialLinks.whatsapp ?? before.socialLinks?.whatsapp ?? null,
    };
  }
  if (input.receiptHeader !== undefined) {
    patch.receiptHeader = input.receiptHeader ?? "";
  }
  if (input.receiptFooter !== undefined) {
    patch.receiptFooter = input.receiptFooter ?? "";
  }
  if (input.additionalNotes !== undefined) {
    patch.additionalNotes = input.additionalNotes;
  }

  const updated = await SettingModel.findOneAndUpdate(
    { scope: "tenant", ownerId: user.ownerId },
    { $set: patch },
    { new: true },
  ).lean();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    action: ActivityActionEnum.PHARMACY_PROFILE_UPDATED,
    entityType: "pharmacy_profile",
    entityId: updated?._id,
    oldValues: {
      businessName: before.businessName,
      commercialName: before.commercialName,
      businessPhone: before.businessPhone,
      businessAddress: before.businessAddress,
    },
    newValues: {
      businessName: updated?.businessName,
      commercialName: updated?.commercialName,
      businessPhone: updated?.businessPhone,
      businessAddress: updated?.businessAddress,
    },
    ip,
  });

  return buildPharmacyProfileDto(updated);
};

export const uploadPharmacyLogo = async (uploadedFile, user, ip) => {
  const dims = validateLogoImage({
    buffer: uploadedFile.buffer,
    mimeType: uploadedFile.mimeType,
    size: uploadedFile.size,
  });

  const before = await getTenantSettings(user.ownerId);
  const oldLogoFileId = before.logoFileId ?? null;

  const savedFile = await savePrivateFile({
    file: uploadedFile,
    category: FileCategoryEnum.PHARMACY_LOGO,
    subDir: "pharmacy-logos",
    ownerId: user.ownerId,
    uploadedBy: user._id,
  });

  const now = new Date();
  const updated = await SettingModel.findOneAndUpdate(
    { scope: "tenant", ownerId: user.ownerId },
    {
      $set: {
        logoFileId: savedFile._id,
        logoUpdatedAt: now,
        updatedBy: user._id,
      },
    },
    { new: true },
  ).lean();

  // Safely clean up previous logo file belonging to this same tenant
  if (oldLogoFileId && String(oldLogoFileId) !== String(savedFile._id)) {
    const oldDoc = await FileModel.findOneAndDelete({
      _id: oldLogoFileId,
      ownerId: user.ownerId,
      category: FileCategoryEnum.PHARMACY_LOGO,
    }).lean();
    if (oldDoc) {
      await unlink(resolvePrivateFilePath(oldDoc)).catch(() => {});
    }
  }

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    action: ActivityActionEnum.PHARMACY_LOGO_UPDATED,
    entityType: "pharmacy_profile",
    entityId: updated?._id,
    newValues: {
      logoFileId: savedFile._id,
      mimeType: savedFile.mimeType,
      width: dims.width,
      height: dims.height,
      size: savedFile.size,
    },
    ip,
  });

  return buildPharmacyProfileDto(updated);
};

export const deletePharmacyLogo = async (user, ip) => {
  const before = await getTenantSettings(user.ownerId);
  const oldLogoFileId = before.logoFileId ?? null;

  const updated = await SettingModel.findOneAndUpdate(
    { scope: "tenant", ownerId: user.ownerId },
    {
      $set: {
        logoFileId: null,
        logoUpdatedAt: new Date(),
        updatedBy: user._id,
      },
    },
    { new: true },
  ).lean();

  if (oldLogoFileId) {
    const oldDoc = await FileModel.findOneAndDelete({
      _id: oldLogoFileId,
      ownerId: user.ownerId,
      category: FileCategoryEnum.PHARMACY_LOGO,
    }).lean();
    if (oldDoc) {
      await unlink(resolvePrivateFilePath(oldDoc)).catch(() => {});
    }
  }

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    action: ActivityActionEnum.PHARMACY_LOGO_UPDATED,
    entityType: "pharmacy_profile",
    entityId: updated?._id,
    newValues: { logoFileId: null, removed: true },
    ip,
  });

  return buildPharmacyProfileDto(updated);
};
