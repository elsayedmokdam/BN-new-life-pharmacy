import { Router } from "express";
import multer from "multer";
import {
  RoleEnum,
  isBranchScopedRole,
} from "../../common/enum/index.js";
import { BadRequestException, ForbiddenException } from "../../common/exceptions/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  subscriptionGuardMiddleware as subscriptionGuard,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  addBarcodeSchema,
  archiveMedicineSchema,
  createMedicineSchema,
  deleteBarcodeSchema,
  importCatalogSchema,
  listMedicinesSchema,
  lookupByBarcodeParamSchema,
  lookupMedicineSchema,
  medicineIdSchema,
  scanBarcodeSchema,
  updateBarcodeSchema,
  updateMedicineSchema,
  verifyMedicineSchema,
} from "../../schema/medicine/medicine.schema.js";
import {
  addAlternativeBarcode,
  archiveMedicine,
  createMedicine,
  deactivateMedicineBarcode,
  getMedicine,
  identifyMedicineByBarcode,
  importMedicineCatalog,
  listMedicines,
  lookupMedicines,
  scanMedicineBarcode,
  updateMedicine,
  updateMedicineBarcode,
  verifyMedicine,
} from "./medicine.service.js";

const catalogUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 20 },
});

const optionalCatalogFile = (req, res, next) => {
  if (!req.is("multipart/form-data")) return next();
  catalogUpload.single("file")(req, res, (err) => {
    if (err) return next(BadRequestException({ message: err.message }));
    next();
  });
};

const router = Router();
router.use(authentication());

router.get("/", validation(listMedicinesSchema), async (req, res) =>
  successResponse({
    res,
    data: await listMedicines(req.validated.query, req.user),
  }),
);

router.get(
  "/lookup",
  authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF),
  validation(lookupMedicineSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await lookupMedicines(req.validated.query, req.user),
    }),
);

router.get(
  "/barcode/:code",
  validation(lookupByBarcodeParamSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await identifyMedicineByBarcode(req.validated.params.code, req.user, {
        branchId: req.validated.query.branchId,
      }),
    }),
);

router.post(
  "/scan-barcode",
  validation(scanBarcodeSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await scanMedicineBarcode(req.validated.body.barcode, req.user, {
        branchId: req.validated.body.branchId,
      }),
    }),
);

router.post(
  "/import",
  authorization(RoleEnum.SUPER_ADMIN, RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  optionalCatalogFile,
  validation(importCatalogSchema),
  async (req, res) => {
    const body = req.validated.body;
    const dryRun = body.dryRun === true || body.dryRun === "true";
    return successResponse({
      res,
      status: dryRun ? 200 : 201,
      message: dryRun
        ? "Catalog import preview generated"
        : "Catalog import completed",
      data: await importMedicineCatalog(
        {
          file: req.file,
          records: body.records,
          dataSource: body.dataSource,
          dryRun,
        },
        req.user,
        req.ip,
      ),
    });
  },
);

const allowMedicineCreation = (req, res, next) => {
  const role = req.user?.role;
  if (role === RoleEnum.SUPER_ADMIN || role === RoleEnum.OWNER) return next();
  if (
    isBranchScopedRole(role) &&
    (req.user?.permissions?.canCreateMedicines === true ||
      req.user?.permissions?.canCreatePurchases !== false)
  ) {
    return next();
  }
  throw ForbiddenException({
    message: "You do not have permission to create medicines",
  });
};

const allowBarcodeRegistration = (req, res, next) => {
  const role = req.user?.role;
  if (role === RoleEnum.SUPER_ADMIN || role === RoleEnum.OWNER) return next();
  if (
    isBranchScopedRole(role) &&
    (req.user?.permissions?.canRegisterBarcodes === true ||
      req.user?.permissions?.canCreatePurchases !== false)
  ) {
    return next();
  }
  throw ForbiddenException({
    message: "You do not have permission to register barcodes",
  });
};

router.post(
  "/",
  allowMedicineCreation,
  subscriptionGuard({ write: true }),
  validation(createMedicineSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Medicine created",
      data: await createMedicine(req.validated.body, req.user, req.ip),
    }),
);

router.get("/:id", validation(medicineIdSchema), async (req, res) =>
  successResponse({
    res,
    data: await getMedicine(req.validated.params.id, req.user),
  }),
);

router.patch(
  "/:id",
  authorization(RoleEnum.SUPER_ADMIN, RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  validation(updateMedicineSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Medicine updated",
      data: await updateMedicine(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.patch(
  "/:id/archive",
  authorization(RoleEnum.SUPER_ADMIN, RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  validation(archiveMedicineSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Medicine status updated",
      data: await archiveMedicine(
        req.validated.params.id,
        req.validated.body.status,
        req.user,
        req.ip,
      ),
    }),
);

router.patch(
  "/:id/verify",
  authorization(RoleEnum.SUPER_ADMIN, RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  validation(verifyMedicineSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Medicine verification updated",
      data: await verifyMedicine(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/:id/barcodes",
  allowBarcodeRegistration,
  subscriptionGuard({ write: true }),
  validation(addBarcodeSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Alternative barcode added",
      data: await addAlternativeBarcode(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.patch(
  "/:id/barcodes/:barcodeId",
  authorization(RoleEnum.SUPER_ADMIN, RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  validation(updateBarcodeSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Barcode updated",
      data: await updateMedicineBarcode(
        req.validated.params.id,
        req.validated.params.barcodeId,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.delete(
  "/:id/barcodes/:barcodeId",
  authorization(RoleEnum.SUPER_ADMIN, RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  validation(deleteBarcodeSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Barcode deactivated",
      data: await deactivateMedicineBarcode(
        req.validated.params.id,
        req.validated.params.barcodeId,
        req.user,
        req.ip,
      ),
    }),
);

export default router;
