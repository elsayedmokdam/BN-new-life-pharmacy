import { Router } from "express";
import { existsSync } from "node:fs";
import {
  ActivityActionEnum,
  FileCategoryEnum,
  RoleEnum,
  isBranchScopedRole,
} from "../../common/enum/index.js";
import {
  ForbiddenException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import {
  FileModel,
  MarketplaceListingModel,
  PlatformServiceModel,
  PrescriptionScanModel,
  ServiceRequestModel,
  SupportTicketModel,
} from "../../DB/models/index.js";
import {
  authenticationMiddleware as authentication,
  resolvePrivateFilePath,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import { idSchema } from "../../schema/common/common.schema.js";

const router = Router();
router.use(authentication());

router.get("/:id", validation(idSchema), async (req, res) => {
  const file = await FileModel.findById(req.validated.params.id).lean();
  if (!file) throw NotFoundException({ message: "File not found" });

  // Tenant & role isolation check on private file downloads
  if (req.user.role === RoleEnum.SUPER_ADMIN) {
    if (
      file.category === FileCategoryEnum.SUBSCRIPTION_VOUCHER ||
      file.category === FileCategoryEnum.PLATFORM_SERVICE_IMAGE
    ) {
      // Allowed: platform subscription cash voucher or platform service banner
    } else if (file.category === FileCategoryEnum.SUPPORT_ATTACHMENT) {
      const linked = await SupportTicketModel.exists({
        "messages.attachmentFileIds": file._id,
      });
      if (!linked) {
        throw ForbiddenException({
          message: "Super Admin can only access attachments linked to support tickets",
        });
      }
    } else if (file.category === FileCategoryEnum.SERVICE_REQUEST_ATTACHMENT) {
      const linked = await ServiceRequestModel.exists({
        $or: [
          { attachmentFileIds: file._id },
          { "activities.attachmentFileIds": file._id },
        ],
      });
      if (!linked) {
        throw ForbiddenException({
          message:
            "Super Admin can only access attachments linked to service requests",
        });
      }
    } else {
      throw ForbiddenException({
        message: "Super Admin cannot access private pharmacy documents",
      });
    }
  } else {
    if (file.category === FileCategoryEnum.PLATFORM_SERVICE_IMAGE) {
      if (isBranchScopedRole(req.user.role)) {
        throw ForbiddenException({
          message: "Platform service media is only available to pharmacy owners",
        });
      }
      const linkedPublished = await PlatformServiceModel.exists({
        imageFileId: file._id,
        isActive: true,
        isPublished: true,
        isArchived: false,
      });
      if (!linkedPublished) {
        throw NotFoundException({ message: "Service image not found" });
      }
    } else if (file.category === FileCategoryEnum.MARKETPLACE_LISTING_IMAGE) {
      // Cross-owner B2B Marketplace media: strictly Pharmacy Owners only;
      // drafts remain private to their own publisher.
      if (req.user.role !== RoleEnum.OWNER) {
        throw ForbiddenException({
          message: "Marketplace media is only available to pharmacy owners",
        });
      }
      const linkedVisible = await MarketplaceListingModel.exists({
        imageFileIds: file._id,
        $or: [{ ownerId: req.user._id }, { status: { $ne: "draft" } }],
      });
      if (!linkedVisible) {
        throw NotFoundException({ message: "Marketplace image not found" });
      }
    } else {
      if (String(file.ownerId) !== String(req.user.ownerId)) {
        throw ForbiddenException({ message: "Access to this file is denied" });
      }
      // Staff must never download owner-only billing vouchers, support attachments, or service request attachments
      if (
        isBranchScopedRole(req.user.role) &&
        (file.category === FileCategoryEnum.SUBSCRIPTION_VOUCHER ||
          file.category === FileCategoryEnum.SUPPORT_ATTACHMENT ||
          file.category === FileCategoryEnum.SERVICE_REQUEST_ATTACHMENT)
      ) {
        throw ForbiddenException({
          message: "Only the pharmacy owner can access this document",
        });
      }
      // Owners must never download attachments attached to Super Admin internal-only support notes
      if (file.category === FileCategoryEnum.SUPPORT_ATTACHMENT) {
        const visibleToOwner = await SupportTicketModel.exists({
          ownerId: req.user.ownerId,
          messages: {
            $elemMatch: {
              attachmentFileIds: file._id,
              isInternal: { $ne: true },
            },
          },
        });
        if (!visibleToOwner) {
          throw ForbiddenException({ message: "Access to this file is denied" });
        }
      }
    }
  }

  // Strict privacy & branch isolation for patient prescription images
  if (file.category === FileCategoryEnum.PRESCRIPTION) {
    const scan = await PrescriptionScanModel.findOne({
      fileId: file._id,
      ownerId: req.user.ownerId,
    })
      .select("_id branchId imagePurgedAt")
      .lean();

    if (!scan || scan.imagePurgedAt) {
      throw NotFoundException({ message: "Prescription image is no longer available" });
    }

    if (isBranchScopedRole(req.user.role)) {
      if (req.user.permissions?.canUseAiPrescriptionScanner !== true) {
        throw ForbiddenException({
          message: "You do not have permission to access prescription images",
        });
      }
      if (!req.user.assignedBranchIds.includes(String(scan.branchId))) {
        throw ForbiddenException({
          message: "You are not assigned to the branch for this prescription",
        });
      }
    }

    await logActivity({
      userId: req.user._id,
      ownerId: req.user.ownerId,
      branchId: scan.branchId,
      action: ActivityActionEnum.PRESCRIPTION_IMAGE_ACCESSED,
      entityType: "prescription_scan",
      entityId: scan._id,
      newValues: { fileId: file._id },
      ip: req.ip,
    });
  }

  const fullPath = resolvePrivateFilePath(file);
  if (!existsSync(fullPath)) {
    throw NotFoundException({ message: "File missing on storage" });
  }

  res.setHeader("Content-Type", file.mimeType);
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (file.mimeType === "application/pdf") {
    res.setHeader("Content-Security-Policy", "sandbox");
  }
  res.setHeader("Content-Disposition", "inline");
  res.setHeader(
    "Cache-Control",
    file.category === FileCategoryEnum.PRESCRIPTION
      ? "private, no-store"
      : "private, max-age=300",
  );
  res.sendFile(fullPath);
});

export default router;
