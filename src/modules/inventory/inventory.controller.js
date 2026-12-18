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
  availabilitySchema,
  createAdjustmentSchema,
  deadStockSchema,
  expiryAlertSchema,
  listAdjustmentsSchema,
  listBatchesSchema,
  listInventorySchema,
  listMovementsSchema,
  removeStockSchema,
  resetInventorySchema,
} from "../../schema/inventory/inventory.schema.js";
import {
  cancelTransferSchema,
  createTransferSchema,
  dispatchTransferSchema,
  listTransfersSchema,
  receiveTransferSchema,
  rejectTransferSchema,
  resolveDiscrepancySchema,
  transferIdParamSchema,
  updateStockThresholdSchema,
} from "../../schema/inventory/transfer.schema.js";
import {
  forecastDetailSchema,
  forecastSummarySchema,
  listForecastsSchema,
  recalculateForecastsSchema,
  updateMedicineForecastSettingsSchema,
} from "../../schema/inventory/forecasting.schema.js";
import {
  getForecastSummary,
  getMedicineForecastDetail,
  listForecasts,
  recalculateForecastsForOwner,
  updateMedicineForecastSettings,
} from "./forecasting.service.js";
import {
  createStockAdjustment,
  getDeadStockReport,
  getExpiryAlerts,
  getLowStockAlerts,
  listBatches,
  listInventory,
  listMovements,
  listStockAdjustments,
  removeStockFromBranch,
  resetInventory,
  searchCrossBranchAvailability,
  updateStockThreshold,
} from "./inventory.service.js";
import {
  approveTransfer,
  cancelTransfer,
  completeTransfer,
  dispatchTransfer,
  getTransferById,
  listTransfers,
  receiveTransfer,
  rejectTransfer,
  requestTransfer,
  resolveTransferDiscrepancy,
  submitDraftTransfer,
} from "./transfer.service.js";

const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF));

router.get("/", validation(listInventorySchema), async (req, res) =>
  successResponse({
    res,
    data: await listInventory(req.validated.query, req.user),
  }),
);

router.get(
  "/availability",
  requirePermission("canSearchCrossBranch"),
  validation(availabilitySchema),
  async (req, res) =>
    successResponse({
      res,
      data: await searchCrossBranchAvailability(req.validated.query, req.user),
    }),
);

router.get("/batches", validation(listBatchesSchema), async (req, res) =>
  successResponse({
    res,
    data: await listBatches(req.validated.query, req.user),
  }),
);

router.get(
  "/movements",
  authorization(RoleEnum.OWNER),
  validation(listMovementsSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listMovements(req.validated.query, req.user),
    }),
);

router.get(
  "/adjustments",
  requirePermission("canViewInventory"),
  validation(listAdjustmentsSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listStockAdjustments(req.validated.query, req.user),
    }),
);

router.post(
  "/adjustments",
  subscriptionGuard({ write: true }),
  requirePermission("canPerformStockAdjustments"),
  validation(createAdjustmentSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Stock adjustment recorded",
      data: await createStockAdjustment(req.validated.body, req.user, req.ip),
    }),
);

// Controlled Stock Removal From a Branch (Module 1)
router.post(
  "/remove-stock",
  subscriptionGuard({ write: true }),
  requirePermission("canPerformStockAdjustments"),
  validation(removeStockSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Stock quantity removed successfully",
      data: await removeStockFromBranch(req.validated.body, req.user, req.ip),
    }),
);

// Owner-only double-confirmed + password-verified Stock Reset (BR-07)
router.post(
  "/reset",
  authorization(RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  validation(resetInventorySchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Inventory reset completed and audited",
      data: await resetInventory(req.validated.body, req.user, req.ip),
    }),
);

router.get(
  "/alerts/low-stock",
  requirePermission("canViewStockAlerts"),
  async (req, res) =>
    successResponse({
      res,
      data: await getLowStockAlerts(req.query, req.user),
    }),
);

// Smart Inventory Forecasting & Predictive Stock Alerts (Subscription-gated via Layer 1 + Permission-gated via Layer 2)
router.get(
  "/forecasts",
  subscriptionGuard({ feature: "inventoryForecasting", write: false }),
  requirePermission("canViewStockAlerts"),
  validation(listForecastsSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listForecasts(req.validated.query, req.user),
    }),
);

router.get(
  "/forecasts/summary",
  subscriptionGuard({ feature: "inventoryForecasting", write: false }),
  requirePermission("canViewStockAlerts"),
  validation(forecastSummarySchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getForecastSummary(req.validated.query, req.user),
    }),
);

router.get(
  "/forecasts/:branchId/:medicineId",
  subscriptionGuard({ feature: "inventoryForecasting", write: false }),
  requirePermission("canViewStockAlerts"),
  validation(forecastDetailSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getMedicineForecastDetail(
        req.validated.params.branchId,
        req.validated.params.medicineId,
        req.user,
      ),
    }),
);

router.post(
  "/forecasts/recalculate",
  authorization(RoleEnum.OWNER),
  subscriptionGuard({ feature: "inventoryForecasting", write: true }),
  validation(recalculateForecastsSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Inventory forecasts recalculated",
      data: await recalculateForecastsForOwner(req.user.ownerId, {
        branchId: req.validated.body.branchId ?? null,
        medicineIds: req.validated.body.medicineId
          ? [req.validated.body.medicineId]
          : null,
        skipEntitlementCheck: true,
      }),
    }),
);

router.patch(
  "/forecasts/medicine-settings/:medicineId",
  authorization(RoleEnum.OWNER),
  subscriptionGuard({ feature: "inventoryForecasting", write: true }),
  validation(updateMedicineForecastSettingsSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Medicine forecasting settings updated",
      data: await updateMedicineForecastSettings(
        req.validated.params.medicineId,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.get(
  "/alerts/expiry",
  requirePermission("canViewStockAlerts"),
  validation(expiryAlertSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getExpiryAlerts(req.validated.query, req.user),
    }),
);

router.get(
  "/alerts/dead-stock",
  authorization(RoleEnum.OWNER),
  validation(deadStockSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getDeadStockReport(req.validated.query, req.user),
    }),
);

// Controlled Branch Stock Transfers (Complete Multi-Step Lifecycle)
router.get(
  "/transfers",
  validation(listTransfersSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listTransfers(req.validated.query, req.user),
    }),
);

router.get(
  "/transfers/:id",
  validation(transferIdParamSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getTransferById(req.validated.params.id, req.user),
    }),
);

router.post(
  "/transfers",
  subscriptionGuard({ write: true }),
  validation(createTransferSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Branch stock transfer created",
      data: await requestTransfer(req.validated.body, req.user, req.ip),
    }),
);

router.post(
  "/transfers/:id/submit",
  subscriptionGuard({ write: true }),
  validation(transferIdParamSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Draft transfer submitted for approval",
      data: await submitDraftTransfer(req.validated.params.id, req.user, req.ip),
    }),
);

router.post(
  "/transfers/:id/approve",
  subscriptionGuard({ write: true }),
  validation(transferIdParamSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Stock transfer approved",
      data: await approveTransfer(req.validated.params.id, req.user, req.ip),
    }),
);

router.post(
  "/transfers/:id/dispatch",
  subscriptionGuard({ write: true }),
  validation(dispatchTransferSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Stock transfer dispatched (in transit)",
      data: await dispatchTransfer(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/transfers/:id/receive",
  subscriptionGuard({ write: true }),
  validation(receiveTransferSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Stock transfer receipt recorded",
      data: await receiveTransfer(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/transfers/:id/discrepancies/:discrepancyId/resolve",
  subscriptionGuard({ write: true }),
  validation(resolveDiscrepancySchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Transfer discrepancy resolved",
      data: await resolveTransferDiscrepancy(
        req.validated.params.id,
        req.validated.params.discrepancyId,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/transfers/:id/cancel",
  subscriptionGuard({ write: true }),
  validation(cancelTransferSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Stock transfer cancelled",
      data: await cancelTransfer(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/transfers/:id/complete",
  subscriptionGuard({ write: true }),
  validation(transferIdParamSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Stock transfer completed and branch inventories updated",
      data: await completeTransfer(req.validated.params.id, req.user, req.ip),
    }),
);

router.post(
  "/transfers/:id/reject",
  subscriptionGuard({ write: true }),
  validation(rejectTransferSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Stock transfer rejected",
      data: await rejectTransfer(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.patch(
  "/:id/threshold",
  subscriptionGuard({ write: true }),
  requirePermission("canPerformStockAdjustments"),
  validation(updateStockThresholdSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Stock threshold updated",
      data: await updateStockThreshold(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

export default router;
