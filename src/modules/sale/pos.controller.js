import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  fileUploadMiddleware,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import { ALLOWED_IMAGE_MIMES } from "../../middleware/uploadFiles.middleware.js";
import {
  posScanSchema,
  posSmartSearchSchema,
} from "../../schema/sale/sale.schema.js";
import { identifyMedicineFromPosImage } from "./posImageIdentify.service.js";
import { smartPosMedicineSearch } from "./posSmartSearch.service.js";
import { scanBarcodeForPos } from "./sale.service.js";

const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF));

router.get("/smart-search", validation(posSmartSearchSchema), async (req, res) =>
  successResponse({
    res,
    data: await smartPosMedicineSearch(req.validated.query, req.user),
  }),
);

router.post("/scan", validation(posScanSchema), async (req, res) =>
  successResponse({
    res,
    data: await scanBarcodeForPos(req.validated.body, req.user),
  }),
);

router.post(
  "/identify-image",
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

export default router;
