import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import {
  generateRateLimiter,
  successResponse,
} from "../../common/utils/index.js";
import {
  ALLOWED_DOC_MIMES,
  ALLOWED_IMAGE_MIMES,
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  fileUploadMiddleware,
  multiFileUploadMiddleware,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import { idSchema } from "../../schema/common/common.schema.js";
import {
  adminCreateServiceSchema,
  adminInternalNoteSchema,
  adminLinkLeadSchema,
  adminUpdateServiceRequestSchema,
  adminUpdateServiceSchema,
  createOwnerServiceRequestSchema,
  createPublicServiceLeadSchema,
  listServiceRequestsSchema,
  listServicesSchema,
  ownerAdditionalInfoSchema,
  ownerCancelServiceRequestSchema,
} from "../../schema/platformService/platformService.schema.js";
import {
  adminAddInternalNote,
  adminCreateService,
  adminDeleteOrArchiveService,
  adminGetServiceRequestById,
  adminLinkPublicLeadToOwner,
  adminListServiceRequests,
  adminListServices,
  adminListSuperAdmins,
  adminUpdateService,
  adminUpdateServiceRequest,
  cancelOwnerServiceRequest,
  createOwnerServiceRequest,
  createPublicServiceLead,
  getOwnerServiceById,
  getOwnerServiceRequestById,
  listOwnerServiceRequests,
  listOwnerServices,
  listPublicLoginServices,
  servePublicServiceImage,
  submitOwnerAdditionalInfo,
} from "./platformService.service.js";

const router = Router();

const publicBrowseLimiter = generateRateLimiter({ ttl: 5, limit: 120 });
const publicLeadLimiter = generateRateLimiter({ ttl: 15, limit: 10 });

/* ========================================================================== *
 *  PUBLIC (UNAUTHENTICATED — LOGIN PAGE)                                     *
 * ========================================================================== */

router.get("/public", publicBrowseLimiter, async (req, res) =>
  successResponse({
    res,
    data: await listPublicLoginServices(req.query),
  }),
);

router.get(
  "/public/images/:id",
  publicBrowseLimiter,
  validation(idSchema),
  async (req, res) => servePublicServiceImage(req.validated.params.id, res),
);

router.post(
  "/public/leads",
  publicLeadLimiter,
  validation(createPublicServiceLeadSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Service inquiry submitted for platform review",
      data: await createPublicServiceLead(req.validated.body, req.ip),
    }),
);

/* ========================================================================== *
 *  OWNER-ONLY MARKETPLACE & MY SERVICE REQUESTS                              *
 *  (Platform-level: NOT subscription-gated; Employees strictly blocked 403)  *
 * ========================================================================== */

router.get(
  "/owner/catalog",
  authentication(),
  authorization(RoleEnum.OWNER),
  validation(listServicesSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listOwnerServices(req.validated.query),
    }),
);

router.get(
  "/owner/catalog/:id",
  authentication(),
  authorization(RoleEnum.OWNER),
  validation(idSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getOwnerServiceById(req.validated.params.id),
    }),
);

router.get(
  "/owner/requests",
  authentication(),
  authorization(RoleEnum.OWNER),
  validation(listServiceRequestsSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listOwnerServiceRequests(req.validated.query, req.user),
    }),
);

router.get(
  "/owner/requests/:id",
  authentication(),
  authorization(RoleEnum.OWNER),
  validation(idSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getOwnerServiceRequestById(req.validated.params.id, req.user),
    }),
);

router.post(
  "/owner/requests",
  authentication(),
  authorization(RoleEnum.OWNER),
  multiFileUploadMiddleware({
    fieldName: "attachments",
    allowedMimes: ALLOWED_DOC_MIMES,
    maxFiles: 5,
    maxMb: 8,
  }),
  validation(createOwnerServiceRequestSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Service request submitted successfully",
      data: await createOwnerServiceRequest(
        req.validated.body,
        req.uploadedFiles,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/owner/requests/:id/cancel",
  authentication(),
  authorization(RoleEnum.OWNER),
  validation(ownerCancelServiceRequestSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Service request cancelled",
      data: await cancelOwnerServiceRequest(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/owner/requests/:id/info",
  authentication(),
  authorization(RoleEnum.OWNER),
  multiFileUploadMiddleware({
    fieldName: "attachments",
    allowedMimes: ALLOWED_DOC_MIMES,
    maxFiles: 5,
    maxMb: 8,
  }),
  validation(ownerAdditionalInfoSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Additional information submitted",
      data: await submitOwnerAdditionalInfo(
        req.validated.params.id,
        req.validated.body,
        req.uploadedFiles,
        req.user,
        req.ip,
      ),
    }),
);

/* ========================================================================== *
 *  SUPER ADMIN — SERVICES & REQUESTS MANAGEMENT                              *
 * ========================================================================== */

router.get(
  "/admin/services",
  authentication(),
  authorization(RoleEnum.SUPER_ADMIN),
  validation(listServicesSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await adminListServices(req.validated.query),
    }),
);

router.post(
  "/admin/services",
  authentication(),
  authorization(RoleEnum.SUPER_ADMIN),
  fileUploadMiddleware({
    fieldName: "image",
    allowedMimes: ALLOWED_IMAGE_MIMES,
    required: false,
    maxMb: 5,
  }),
  validation(adminCreateServiceSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Platform service created",
      data: await adminCreateService(
        req.validated.body,
        req.uploadedFile,
        req.user,
        req.ip,
      ),
    }),
);

router.patch(
  "/admin/services/:id",
  authentication(),
  authorization(RoleEnum.SUPER_ADMIN),
  fileUploadMiddleware({
    fieldName: "image",
    allowedMimes: ALLOWED_IMAGE_MIMES,
    required: false,
    maxMb: 5,
  }),
  validation(adminUpdateServiceSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Platform service updated",
      data: await adminUpdateService(
        req.validated.params.id,
        req.validated.body,
        req.uploadedFile,
        req.user,
        req.ip,
      ),
    }),
);

router.delete(
  "/admin/services/:id",
  authentication(),
  authorization(RoleEnum.SUPER_ADMIN),
  validation(idSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await adminDeleteOrArchiveService(
        req.validated.params.id,
        req.user,
        req.ip,
      ),
    }),
);

router.get(
  "/admin/admins",
  authentication(),
  authorization(RoleEnum.SUPER_ADMIN),
  async (_req, res) =>
    successResponse({
      res,
      data: await adminListSuperAdmins(),
    }),
);

router.get(
  "/admin/requests",
  authentication(),
  authorization(RoleEnum.SUPER_ADMIN),
  validation(listServiceRequestsSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await adminListServiceRequests(req.validated.query),
    }),
);

router.get(
  "/admin/requests/:id",
  authentication(),
  authorization(RoleEnum.SUPER_ADMIN),
  validation(idSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await adminGetServiceRequestById(req.validated.params.id),
    }),
);

router.patch(
  "/admin/requests/:id",
  authentication(),
  authorization(RoleEnum.SUPER_ADMIN),
  validation(adminUpdateServiceRequestSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Service request updated",
      data: await adminUpdateServiceRequest(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/admin/requests/:id/internal-notes",
  authentication(),
  authorization(RoleEnum.SUPER_ADMIN),
  validation(adminInternalNoteSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Internal note added",
      data: await adminAddInternalNote(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/admin/requests/:id/link-owner",
  authentication(),
  authorization(RoleEnum.SUPER_ADMIN),
  validation(adminLinkLeadSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Lead verified and linked to pharmacy owner",
      data: await adminLinkPublicLeadToOwner(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

export default router;
