import { Router } from "express";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  parseBarcodeSchema,
  searchBarcodeSchema,
} from "../../schema/medicine/medicine.schema.js";
import { parseScannedBarcode } from "./barcode.parser.js";
import { searchBarcodesByPrefix } from "./barcodeSearch.service.js";

const router = Router();
router.use(authentication());

router.get("/search", validation(searchBarcodeSchema), async (req, res) => {
  const { q, branchId, includeCatalog, limit } = req.validated.query;
  const data = await searchBarcodesByPrefix(
    {
      q,
      branchId,
      includeCatalog: includeCatalog === "true",
      limit,
    },
    req.user,
  );
  return successResponse({ res, data });
});

router.post("/parse", validation(parseBarcodeSchema), async (req, res) => {
  const parsed = parseScannedBarcode(req.validated.body.barcode);
  return successResponse({ res, data: parsed });
});

export default router;
