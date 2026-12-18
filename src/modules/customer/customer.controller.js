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
  adjustCustomerBalanceSchema,
  createCustomerSchema,
  customerIdSchema,
  listCustomersSchema,
  recordCustomerCollectionSchema,
  updateCustomerSchema,
} from "../../schema/customer/customer.schema.js";
import {
  adjustCustomerBalance,
  createCustomer,
  getCustomer,
  getCustomerLedger,
  getCustomerSalesHistory,
  listCustomers,
  recordCustomerCollection,
  updateCustomer,
} from "./customer.service.js";

const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF));

router.get("/", validation(listCustomersSchema), async (req, res) =>
  successResponse({
    res,
    data: await listCustomers(req.validated.query, req.user),
  }),
);

router.post(
  "/",
  subscriptionGuard({ write: true }),
  validation(createCustomerSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Customer created",
      data: await createCustomer(req.validated.body, req.user, req.ip),
    }),
);

router.get("/:id", validation(customerIdSchema), async (req, res) =>
  successResponse({
    res,
    data: await getCustomer(req.validated.params.id, req.user),
  }),
);

router.patch(
  "/:id",
  subscriptionGuard({ write: true }),
  validation(updateCustomerSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Customer updated",
      data: await updateCustomer(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.get("/:id/sales", validation(customerIdSchema), async (req, res) =>
  successResponse({
    res,
    data: await getCustomerSalesHistory(
      req.validated.params.id,
      req.validated.query,
      req.user,
    ),
  }),
);

router.get("/:id/ledger", validation(customerIdSchema), async (req, res) =>
  successResponse({
    res,
    data: await getCustomerLedger(
      req.validated.params.id,
      req.validated.query,
      req.user,
    ),
  }),
);

router.post(
  "/:id/collections",
  subscriptionGuard({ write: true }),
  requirePermission("canRecordCustomerCollections"),
  validation(recordCustomerCollectionSchema),
  async (req, res) => {
    const result = await recordCustomerCollection(
      req.validated.params.id,
      req.validated.body,
      req.user,
      req.ip,
    );
    return successResponse({
      res,
      status: result.duplicate ? 200 : 201,
      message: result.duplicate
        ? "Duplicate payment ignored"
        : "Customer payment recorded",
      data: result,
    });
  },
);

router.post(
  "/:id/adjustments",
  subscriptionGuard({ write: true }),
  authorization(RoleEnum.OWNER),
  validation(adjustCustomerBalanceSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Customer balance adjusted",
      data: await adjustCustomerBalance(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

export default router;
