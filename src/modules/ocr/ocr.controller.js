import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  fileUploadMiddleware,
  subscriptionGuardMiddleware as subscriptionGuard,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import { idSchema } from "../../schema/common/common.schema.js";
import { createOcrJobSchema } from "../../schema/purchase/purchase.schema.js";
import { createOcrJob, getOcrJob } from "./ocr.service.js";

const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF));

router.post(
  "/jobs",
  subscriptionGuard({ feature: "ocr", write: true }),
  fileUploadMiddleware({ fieldName: "file", required: true }),
  validation(createOcrJobSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Invoice extracted for review (inventory not updated yet)",
      data: await createOcrJob(
        req.validated.body,
        req.uploadedFile,
        req.user,
        req.ip,
      ),
    }),
);

router.get("/jobs/:id", validation(idSchema), async (req, res) =>
  successResponse({
    res,
    data: await getOcrJob(req.validated.params.id, req.user),
  }),
);

export default router;
