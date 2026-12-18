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
import {
  ALLOWED_DOC_MIMES,
  ALLOWED_IMAGE_MIMES,
} from "../../middleware/uploadFiles.middleware.js";
import { idSchema } from "../../schema/common/common.schema.js";
import {
  cancelDeliverySchema,
  dispatchDeliverySchema,
  failOrReturnDeliverySchema,
  listPendingDeliveriesSchema,
  reconcileDeliveryCollectionSchema,
  reverseDeliveryCollectionSchema,
  updateDeliveryStatusSchema,
} from "../../schema/delivery/delivery.schema.js";
import {
  cancelOrFailDelivery,
  dispatchDelivery,
  failOrReturnDelivery,
  listPendingDeliveries,
  reconcileDeliveryCollection,
  reverseDeliveryCollection,
  updateDeliveryStatus,
} from "../delivery/delivery.service.js";
import {
  createReturnSchema,
  createSaleSchema,
  listReturnsSchema,
  listSalesSchema,
  posScanSchema,
  resolveReturnInspectionSchema,
  salePdfSchema,
  searchReturnableSalesSchema,
  verifySalesReturnSchema,
} from "../../schema/sale/sale.schema.js";
import { resolveTenantBranding } from "../settings/branding.service.js";
import { buildSalesInvoicePdf, buildSalesReturnPdf } from "./invoice.pdf.js";
import { identifyMedicineFromPosImage } from "./posImageIdentify.service.js";
import {
  createReturn,
  createSale,
  getSale,
  getSalesReturn,
  listReturnInspections,
  listReturns,
  listSales,
  resolveReturnInspection,
  scanBarcodeForPos,
  searchSalesForReturn,
  verifySalesReturnEligibility,
} from "./sale.service.js";

const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF));

router.get("/", validation(listSalesSchema), async (req, res) =>
  successResponse({ res, data: await listSales(req.validated.query, req.user) }),
);

router.post(
  "/pos/scan",
  validation(posScanSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await scanBarcodeForPos(req.validated.body, req.user),
    }),
);

router.post(
  "/pos/identify-image",
  fileUploadMiddleware({
    fieldName: "file",
    allowedMimes: ALLOWED_IMAGE_MIMES,
    required: true,
    maxMb: 8,
  }),
  async (req, res) =>
    successResponse({
      res,
      data: await identifyMedicineFromPosImage(
        { branchId: req.body?.branchId, file: req.uploadedFile },
        req.user,
      ),
    }),
);

router.post(
  "/",
  subscriptionGuard({ write: true }),
  validation(createSaleSchema),
  async (req, res) => {
    const { sale, duplicate } = await createSale(
      req.validated.body,
      req.user,
      req.ip,
    );
    return successResponse({
      res,
      status: duplicate ? 200 : 201,
      message: duplicate
        ? "Duplicate sale submission ignored"
        : "Cash sale completed",
      data: sale,
    });
  },
);

router.get("/returns", validation(listReturnsSchema), async (req, res) =>
  successResponse({
    res,
    data: await listReturns(req.validated.query, req.user),
  }),
);

router.get(
  "/returns/search",
  validation(searchReturnableSalesSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await searchSalesForReturn(req.validated.query, req.user),
    }),
);

router.get(
  "/returns/:id/pdf",
  validation(salePdfSchema),
  async (req, res) => {
    const ret = await getSalesReturn(req.validated.params.id, req.user);
    const branding = await resolveTenantBranding(req.user.ownerId, {
      includeLogoBuffer: true,
      branch: ret.branch ?? null,
    });
    const buffer = await buildSalesReturnPdf(ret, branding, {
      lang: req.validated.query?.lang ?? "ar",
      format: req.validated.query?.format ?? "a4",
    });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${ret.returnNumber || ret._id}.pdf"`,
    );
    return res.send(buffer);
  },
);

router.post(
  "/returns/verify",
  requirePermission("canProcessReturns"),
  validation(verifySalesReturnSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await verifySalesReturnEligibility(req.validated.body, req.user),
    }),
);

router.get(
  "/returns/inspections",
  requirePermission("canProcessReturns"),
  async (req, res) =>
    successResponse({
      res,
      data: await listReturnInspections(req.query, req.user),
    }),
);

router.post(
  "/returns/inspections/:id/resolve",
  subscriptionGuard({ write: true }),
  requirePermission("canProcessReturns"),
  validation(resolveReturnInspectionSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Quarantined return inspection resolved",
      data: await resolveReturnInspection(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/returns",
  subscriptionGuard({ write: true }),
  requirePermission("canProcessReturns"),
  validation(createReturnSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Cash return processed",
      data: await createReturn(req.validated.body, req.user, req.ip),
    }),
);

router.get(
  "/deliveries/pending",
  validation(listPendingDeliveriesSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listPendingDeliveries(req.validated.query, req.user),
    }),
);

router.post(
  "/:id/delivery-dispatch",
  subscriptionGuard({ write: true }),
  requirePermission("canManageDeliveryInvoices"),
  validation(dispatchDeliverySchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Delivery order dispatched",
      data: await dispatchDelivery(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.patch(
  "/:id/delivery-status",
  subscriptionGuard({ write: true }),
  requirePermission("canManageDeliveryInvoices"),
  validation(updateDeliveryStatusSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Delivery status updated",
      data: await updateDeliveryStatus(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/:id/delivery-collect",
  subscriptionGuard({ write: true }),
  requirePermission("canReconcileDeliveryCash"),
  fileUploadMiddleware({
    fieldName: "receipt",
    allowedMimes: ALLOWED_DOC_MIMES,
    required: false,
    maxMb: 8,
  }),
  validation(reconcileDeliveryCollectionSchema),
  async (req, res) => {
    const result = await reconcileDeliveryCollection(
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
        ? "Duplicate delivery collection ignored"
        : "Delivery collection reconciled",
      data: result,
    });
  },
);

router.post(
  "/:id/delivery-collections/:collectionId/reverse",
  subscriptionGuard({ write: true }),
  authorization(RoleEnum.OWNER),
  validation(reverseDeliveryCollectionSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Delivery collection reversed",
      data: await reverseDeliveryCollection(
        req.validated.params.id,
        req.validated.params.collectionId,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/:id/delivery-fail-return",
  subscriptionGuard({ write: true }),
  requirePermission("canProcessReturns"),
  validation(failOrReturnDeliverySchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Failed delivery routed to quarantined return inspection",
      data: await failOrReturnDelivery(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/:id/delivery-cancel",
  subscriptionGuard({ write: true }),
  requirePermission("canCancelDeliveryInvoices"),
  validation(cancelDeliverySchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Delivery failed/returned and queued for return inspection",
      data: await cancelOrFailDelivery(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.get("/:id/pdf", validation(salePdfSchema), async (req, res) => {
  const sale = await getSale(req.validated.params.id, req.user);
  const branding = await resolveTenantBranding(req.user.ownerId, {
    includeLogoBuffer: true,
    branch: sale.branch ?? null,
  });
  const buffer = await buildSalesInvoicePdf(sale, branding, {
    lang: req.validated.query?.lang ?? "ar",
    format: req.validated.query?.format ?? "a4",
  });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${sale.invoiceNumber}.pdf"`,
  );
  return res.send(buffer);
});

router.get("/:id", validation(idSchema), async (req, res) =>
  successResponse({
    res,
    data: await getSale(req.validated.params.id, req.user),
  }),
);

export default router;
