import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  ALLOWED_DOC_MIMES,
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  multiFileUploadMiddleware,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import { idSchema } from "../../schema/common/common.schema.js";
import {
  createMarketplaceListingSchema,
  listMarketplaceFeedSchema,
  listMyMarketplaceListingsSchema,
  updateMarketplaceListingSchema,
  updateMarketplaceListingStatusSchema,
} from "../../schema/marketplace/marketplace.schema.js";
import {
  createMarketplaceListing,
  deleteMarketplaceListing,
  getMarketplaceListingById,
  getOwnerMarketplaceSellerProfile,
  listMarketplaceFeed,
  listMyMarketplaceListings,
  MAX_MARKETPLACE_IMAGES,
  updateMarketplaceListing,
  updateMarketplaceListingStatus,
} from "./marketplace.service.js";

const router = Router();

/**
 * Pharmacy Owners B2B Marketplace.
 * Strictly Owner-only (`RoleEnum.OWNER`). Staff, Branch Admin, and Super Admin
 * are rejected with 403 Forbidden. Listings are intentionally shared across
 * authenticated Pharmacy Owners while remaining completely decoupled from
 * pharmacy inventory, sales, and financial records.
 */
router.use(authentication(), authorization(RoleEnum.OWNER));

// Auto-populated seller profile defaults for the Create Listing form
router.get("/seller-profile", async (req, res) =>
  successResponse({
    res,
    data: await getOwnerMarketplaceSellerProfile(req.user),
  }),
);

// Cross-owner Marketplace Feed (search, filters, sorting, server-side pagination)
router.get("/listings", validation(listMarketplaceFeedSchema), async (req, res) =>
  successResponse({
    res,
    data: await listMarketplaceFeed(req.validated.query, req.user),
  }),
);

// Single listing details & seller contact details
router.get("/listings/:id", validation(idSchema), async (req, res) =>
  successResponse({
    res,
    data: await getMarketplaceListingById(req.validated.params.id, req.user),
  }),
);

// Authenticated Owner's own listings ("My Listings") + status counts
router.get(
  "/my",
  validation(listMyMarketplaceListingsSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listMyMarketplaceListings(req.validated.query, req.user),
    }),
);

// Create a new Marketplace listing (supports JSON or multipart/form-data with up to 5 images/attachments)
router.post(
  "/my",
  multiFileUploadMiddleware({
    fieldName: "images",
    allowedMimes: ALLOWED_DOC_MIMES,
    maxFiles: MAX_MARKETPLACE_IMAGES,
  }),
  validation(createMarketplaceListingSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Marketplace listing created",
      data: await createMarketplaceListing(
        req.validated.body,
        req.uploadedFiles,
        req.user,
        req.ip,
      ),
    }),
);

// Update own listing
router.patch(
  "/my/:id",
  multiFileUploadMiddleware({
    fieldName: "images",
    allowedMimes: ALLOWED_DOC_MIMES,
    maxFiles: MAX_MARKETPLACE_IMAGES,
  }),
  validation(updateMarketplaceListingSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Marketplace listing updated",
      data: await updateMarketplaceListing(
        req.validated.params.id,
        req.validated.body,
        req.uploadedFiles,
        req.user,
        req.ip,
      ),
    }),
);

// Change own listing status (draft, published / reactivate, sold, unavailable)
router.patch(
  "/my/:id/status",
  validation(updateMarketplaceListingStatusSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Marketplace listing status updated",
      data: await updateMarketplaceListingStatus(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

// Delete own listing
router.delete("/my/:id", validation(idSchema), async (req, res) =>
  successResponse({
    res,
    message: "Marketplace listing deleted",
    data: await deleteMarketplaceListing(
      req.validated.params.id,
      req.user,
      req.ip,
    ),
  }),
);

export default router;
