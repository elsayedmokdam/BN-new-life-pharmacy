import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import { transactionStatusQuerySchema } from "../../schema/transaction/transaction.schema.js";
import { getTransactionStatus } from "./transaction.service.js";

const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF));

router.get(
  "/status",
  validation(transactionStatusQuerySchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getTransactionStatus(req.validated.query, req.user),
    }),
);

export default router;
