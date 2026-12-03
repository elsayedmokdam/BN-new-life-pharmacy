import { Router } from "express";
import multer from "multer";
import { RoleEnum } from "../../common/enum/index.js";
import {
  BadRequestException,
  ForbiddenException,
} from "../../common/exceptions/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  subscriptionGuardMiddleware as subscriptionGuard,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  catalogBarcodeParamSchema,
  catalogScanBodySchema,
  confirmLinkMedicineSchema,
  importReferenceCatalogSchema,
  searchCatalogSchema,
} from "../../schema/catalog/catalog.schema.js";
import {
  confirmAndLinkCatalogMedicine,
  importReferenceCatalogDataset,
  lookupUnifiedBarcode,
  searchReferenceCatalog,
} from "./catalog.service.js";

const jsonUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024, files: 1, fields: 10 },
});

const optionalJsonFile = (req, res, next) => {
  if (!req.is("multipart/form-data")) return next();
  jsonUpload.single("file")(req, res, (err) => {
    if (err) return next(BadRequestException({ message: err.message }));
    next();
  });
};

const allowCatalogLink = (req, res, next) => {
  const role = req.user?.role;
  if (role === RoleEnum.SUPER_ADMIN || role === RoleEnum.OWNER) return next();
  if (
    role === RoleEnum.STAFF &&
    (req.user?.permissions?.canCreateMedicines === true ||
      req.user?.permissions?.canCreatePurchases !== false)
  ) {
    return next();
  }
  throw ForbiddenException({
    message: "You do not have permission to create or link medicines",
  });
};

const router = Router();
router.use(authentication());

router.get("/", validation(searchCatalogSchema), async (req, res) =>
  successResponse({
    res,
    data: await searchReferenceCatalog(req.validated.query),
  }),
);

router.get(
  "/barcode/:code",
  validation(catalogBarcodeParamSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await lookupUnifiedBarcode(req.validated.params.code, req.user, {
        branchId: req.validated.query.branchId,
      }),
    }),
);

router.post(
  "/scan",
  validation(catalogScanBodySchema),
  async (req, res) =>
    successResponse({
      res,
      data: await lookupUnifiedBarcode(req.validated.body.barcode, req.user, {
        branchId: req.validated.body.branchId,
      }),
    }),
);

router.post(
  "/confirm-link",
  allowCatalogLink,
  subscriptionGuard({ write: true }),
  validation(confirmLinkMedicineSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Medicine confirmed and linked",
      data: await confirmAndLinkCatalogMedicine(
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/import",
  authorization(RoleEnum.SUPER_ADMIN, RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  optionalJsonFile,
  validation(importReferenceCatalogSchema),
  async (req, res) => {
    let records = req.validated.body.records;
    if (!records && req.file?.buffer) {
      try {
        records = JSON.parse(req.file.buffer.toString("utf8"));
      } catch {
        throw BadRequestException({ message: "Invalid JSON file uploaded" });
      }
    }
    if (!Array.isArray(records) || records.length === 0) {
      throw BadRequestException({
        message: "Provide a JSON file or non-empty records array",
      });
    }
    const dryRun =
      req.validated.body.dryRun === true || req.validated.body.dryRun === "true";
    const result = await importReferenceCatalogDataset(
      {
        records,
        source: req.validated.body.source,
        dryRun,
      },
      req.user,
      req.ip,
    );
    return successResponse({
      res,
      status: dryRun ? 200 : 201,
      message: dryRun
        ? "Reference catalog import preview generated"
        : "Reference catalog imported",
      data: result,
    });
  },
);

export default router;
