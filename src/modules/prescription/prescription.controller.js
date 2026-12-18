import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  fileUploadMiddleware,
  requirePermission,
  subscriptionGuardMiddleware as subscriptionGuard,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import { ALLOWED_IMAGE_MIMES } from "../../middleware/uploadFiles.middleware.js";
import { idSchema } from "../../schema/common/common.schema.js";
import {
  confirmPrescriptionSchema,
  reviewPrescriptionSchema,
  scanPrescriptionSchema,
} from "../../schema/prescription/prescription.schema.js";
import {
  confirmPrescriptionToPos,
  getPrescriptionScan,
  reviewPrescriptionScan,
  scanPrescription,
} from "./prescription.service.js";

const router = Router();

// Base auth + role check + Layer 2 employee permissions (Owner always passes requirePermission)
router.use(
  authentication(),
  authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF),
  requirePermission("canUseAiPrescriptionScanner"),
  requirePermission("canCreateSales"),
);

// Write endpoint: requires active/grace subscription with `aiPrescriptionScanner`
router.post(
  "/scan",
  subscriptionGuard({ feature: "aiPrescriptionScanner", write: true }),
  fileUploadMiddleware({
    fieldName: "file",
    allowedMimes: ALLOWED_IMAGE_MIMES,
    required: true,
    maxMb: 8,
  }),
  validation(scanPrescriptionSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Prescription analyzed for pharmacist review (no invoice created yet)",
      data: await scanPrescription(
        req.validated.body,
        req.uploadedFile,
        req.user,
        req.ip,
      ),
    }),
);

// Read-only endpoint: write: false (allows read-only on expired plans if entitled; still blocks suspended/unentitled/!sub)
router.get(
  "/:id",
  subscriptionGuard({ feature: "aiPrescriptionScanner", write: false }),
  validation(idSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getPrescriptionScan(req.validated.params.id, req.user),
    }),
);

// Write endpoint: saves pharmacist review edits
router.patch(
  "/:id/review",
  subscriptionGuard({ feature: "aiPrescriptionScanner", write: true }),
  validation(reviewPrescriptionSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Prescription review saved",
      data: await reviewPrescriptionScan(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

// Write endpoint: prepares POS cart lines (never creates a SalesInvoice or deducts stock!)
router.post(
  "/:id/confirm",
  subscriptionGuard({ feature: "aiPrescriptionScanner", write: true }),
  validation(confirmPrescriptionSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Approved prescription medicines prepared for POS checkout",
      data: await confirmPrescriptionToPos(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

export default router;
