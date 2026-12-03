import { Router } from "express";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import { parseBarcodeSchema } from "../../schema/medicine/medicine.schema.js";
import { parseScannedBarcode } from "./barcode.parser.js";

const router = Router();
router.use(authentication());

router.post("/parse", validation(parseBarcodeSchema), async (req, res) => {
  const parsed = parseScannedBarcode(req.validated.body.barcode);
  return successResponse({ res, data: parsed });
});

export default router;
