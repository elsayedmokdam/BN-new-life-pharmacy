import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  requirePermission,
  subscriptionGuardMiddleware as subscriptionGuard,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  approvePurchaseSchema,
  cancelPurchaseSchema,
  createPurchaseSchema,
  listPurchasesSchema,
  purchaseIdSchema,
  rejectPurchaseSchema,
  updatePurchaseSchema,
} from "../../schema/purchase/purchase.schema.js";
import {
  createPurchaseReturnSchema,
  listPurchaseReturnsSchema,
  purchaseReturnIdSchema,
  rejectPurchaseReturnSchema,
  verifyPurchaseReturnSchema,
} from "../../schema/purchase/purchaseReturn.schema.js";
import {
  approvePurchaseReturn,
  createPurchaseReturn,
  listPurchaseReturns,
  listSupplierCredits,
  rejectPurchaseReturn,
  verifyPurchaseReturnEligibility,
} from "./purchaseReturn.service.js";
import {
  approvePurchase,
  cancelPurchase,
  createPurchase,
  getPurchase,
  listPurchases,
  rejectPurchase,
  updatePurchase,
} from "./purchase.service.js";
import { buildPurchaseInvoicePdf } from "./purchase.pdf.js";
import { resolveTenantBranding } from "../settings/branding.service.js";

const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF));

router.get("/", validation(listPurchasesSchema), async (req, res) =>
  successResponse({
    res,
    data: await listPurchases(req.validated.query, req.user),
  }),
);

router.post(
  "/",
  subscriptionGuard({ write: true }),
  validation(createPurchaseSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Purchase invoice saved (pending approval)",
      data: await createPurchase(req.validated.body, req.user, req.ip),
    }),
);

router.get(
  "/returns",
  validation(listPurchaseReturnsSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listPurchaseReturns(req.validated.query, req.user),
    }),
);

router.post(
  "/returns/verify",
  validation(verifyPurchaseReturnSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await verifyPurchaseReturnEligibility(req.validated.body, req.user),
    }),
);

router.post(
  "/returns",
  subscriptionGuard({ write: true }),
  requirePermission("canCreatePurchaseReturns"),
  validation(createPurchaseReturnSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Purchase return created (pending approval)",
      data: await createPurchaseReturn(req.validated.body, req.user, req.ip),
    }),
);

router.post(
  "/returns/:id/approve",
  subscriptionGuard({ write: true }),
  requirePermission("canApprovePurchaseReturns"),
  validation(purchaseReturnIdSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Purchase return approved, batch stock deducted, and supplier credit created",
      data: await approvePurchaseReturn(req.validated.params.id, req.user, req.ip),
    }),
);

router.post(
  "/returns/:id/reject",
  subscriptionGuard({ write: true }),
  requirePermission("canApprovePurchaseReturns"),
  validation(rejectPurchaseReturnSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Purchase return rejected",
      data: await rejectPurchaseReturn(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.get(
  "/supplier-credits",
  requirePermission("canViewSupplierCredits"),
  async (req, res) =>
    successResponse({
      res,
      data: await listSupplierCredits(req.query, req.user),
    }),
);

router.get("/:id/pdf", validation(purchaseIdSchema), async (req, res) => {
  const purchase = await getPurchase(req.validated.params.id, req.user);
  const branding = await resolveTenantBranding(req.user.ownerId, {
    includeLogoBuffer: true,
    branch:
      purchase.branchId && typeof purchase.branchId === "object"
        ? purchase.branchId
        : null,
  });
  const lang = req.query?.lang === "en" ? "en" : "ar";
  const buffer = await buildPurchaseInvoicePdf({ purchase, branding, lang });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${purchase.invoiceNumber || purchase._id}.pdf"`,
  );
  return res.send(buffer);
});

router.get("/:id", validation(purchaseIdSchema), async (req, res) =>
  successResponse({
    res,
    data: await getPurchase(req.validated.params.id, req.user),
  }),
);

router.patch(
  "/:id",
  subscriptionGuard({ write: true }),
  validation(updatePurchaseSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Purchase invoice updated",
      data: await updatePurchase(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/:id/approve",
  subscriptionGuard({ write: true }),
  requirePermission("canApprovePurchases"),
  validation(approvePurchaseSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Purchase invoice approved and inventory updated",
      data: await approvePurchase(req.validated.params.id, req.user, req.ip),
    }),
);

router.post(
  "/:id/reject",
  subscriptionGuard({ write: true }),
  requirePermission("canApprovePurchases"),
  validation(rejectPurchaseSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Purchase invoice rejected",
      data: await rejectPurchase(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/:id/cancel",
  authorization(RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  validation(cancelPurchaseSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Purchase invoice cancelled",
      data: await cancelPurchase(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

export default router;
