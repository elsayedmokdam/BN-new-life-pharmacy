import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  subscriptionGuardMiddleware as subscriptionGuard,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  createSupplierSchema,
  listSuppliersSchema,
  updateSupplierSchema,
} from "../../schema/supplier/supplier.schema.js";
import {
  createSupplier,
  listSuppliers,
  updateSupplier,
} from "./supplier.service.js";

const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER, RoleEnum.STAFF));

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

export default router;
