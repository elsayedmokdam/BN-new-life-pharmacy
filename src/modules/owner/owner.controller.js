import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  createOwnerSchema,
  listOwnersSchema,
  ownerIdSchema,
  ownerStatusSchema,
  updateOwnerSchema,
} from "../../schema/owner/owner.schema.js";
import {
  createOwner,
  getOwner,
  listOwners,
  setOwnerStatus,
  updateOwner,
} from "./owner.service.js";

const router = Router();
router.use(authentication(), authorization(RoleEnum.SUPER_ADMIN));

router.get("/", validation(listOwnersSchema), async (req, res) =>
  successResponse({ res, data: await listOwners(req.validated.query) }),
);

router.post("/", validation(createOwnerSchema), async (req, res) =>
  successResponse({
    res,
    status: 201,
    message: "Pharmacist owner created",
    data: await createOwner(req.validated.body, req.user, req.ip),
  }),
);

router.get("/:id", validation(ownerIdSchema), async (req, res) =>
  successResponse({ res, data: await getOwner(req.validated.params.id) }),
);

router.patch("/:id", validation(updateOwnerSchema), async (req, res) =>
  successResponse({
    res,
    message: "Pharmacist owner updated",
    data: await updateOwner(
      req.validated.params.id,
      req.validated.body,
      req.user,
      req.ip,
    ),
  }),
);

router.patch("/:id/status", validation(ownerStatusSchema), async (req, res) =>
  successResponse({
    res,
    message: "Owner status updated",
    data: await setOwnerStatus(
      req.validated.params.id,
      req.validated.body.status,
      req.user,
      req.ip,
    ),
  }),
);

export default router;
