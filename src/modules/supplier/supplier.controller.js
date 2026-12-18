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
import { ALLOWED_DOC_MIMES } from "../../middleware/uploadFiles.middleware.js";
import {
  createSupplierSchema,
  listSuppliersSchema,
  updateSupplierSchema,
} from "../../schema/supplier/supplier.schema.js";
import {
  recordSupplierPaymentSchema,
  reverseSupplierPaymentSchema,
  supplierFinancialSummarySchema,
  supplierLedgerSchema,
  supplierStatementPdfSchema,
} from "../../schema/supplier/supplierLedger.schema.js";
import { resolveTenantBranding } from "../settings/branding.service.js";
import {
  createSupplier,
  listSuppliers,
  updateSupplier,
} from "./supplier.service.js";
import {
  getSupplierFinancialSummary,
  getSupplierLedger,
  recordSupplierPayment,
  reverseSupplierPayment,
} from "./supplierLedger.service.js";
import { buildSupplierStatementPdf } from "./supplierStatement.pdf.js";

const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF));

router.get("/", validation(listSuppliersSchema), async (req, res) =>
  successResponse({
    res,
    data: await listSuppliers(req.validated.query, req.user),
  }),
);

router.post(
  "/",
  authorization(RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  validation(createSupplierSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Supplier created",
      data: await createSupplier(req.validated.body, req.user, req.ip),
    }),
);

router.patch(
  "/:id",
  authorization(RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  validation(updateSupplierSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Supplier updated",
      data: await updateSupplier(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.get(
  "/:id/financial-summary",
  requirePermission("canViewSupplierLedger"),
  validation(supplierFinancialSummarySchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getSupplierFinancialSummary(
        req.validated.params.id,
        req.validated.query,
        req.user,
      ),
    }),
);

router.get(
  "/:id/ledger",
  requirePermission("canViewSupplierLedger"),
  validation(supplierLedgerSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getSupplierLedger(
        req.validated.params.id,
        req.validated.query,
        req.user,
      ),
    }),
);

router.post(
  "/:id/payments",
  subscriptionGuard({ write: true }),
  requirePermission("canRecordSupplierPayments"),
  fileUploadMiddleware({
    fieldName: "receipt",
    allowedMimes: ALLOWED_DOC_MIMES,
    required: false,
    maxMb: 8,
  }),
  validation(recordSupplierPaymentSchema),
  async (req, res) => {
    const result = await recordSupplierPayment(
      req.validated.params.id,
      req.validated.body,
      req.uploadedFile ?? null,
      req.user,
      req.ip,
    );
    return successResponse({
      res,
      status: result.duplicate ? 200 : 201,
      message: result.duplicate
        ? "Duplicate supplier payment ignored"
        : "Supplier payment recorded",
      data: result.payment,
    });
  },
);

router.post(
  "/:id/payments/:paymentId/reverse",
  authorization(RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  validation(reverseSupplierPaymentSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Supplier payment reversed",
      data: await reverseSupplierPayment(
        req.validated.params.id,
        req.validated.params.paymentId,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.get(
  "/:id/statement/pdf",
  requirePermission("canViewSupplierLedger"),
  validation(supplierStatementPdfSchema),
  async (req, res) => {
    const ledger = await getSupplierLedger(
      req.validated.params.id,
      {
        ...req.validated.query,
        page: 1,
        limit: 5000,
      },
      req.user,
    );
    const branding = await resolveTenantBranding(req.user.ownerId, {
      includeLogoBuffer: true,
    });
    const buffer = await buildSupplierStatementPdf({
      ledger,
      settings: branding,
      user: req.user,
      lang: req.validated.query?.lang ?? "ar",
      from: req.validated.query?.from ?? null,
      to: req.validated.query?.to ?? null,
    });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="supplier-statement-${req.validated.params.id}.pdf"`,
    );
    return res.send(buffer);
  },
);

export default router;
