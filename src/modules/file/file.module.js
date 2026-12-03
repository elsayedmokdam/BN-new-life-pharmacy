import { Router } from "express";
import { existsSync } from "node:fs";
import { RoleEnum } from "../../common/enum/index.js";
import {
  ForbiddenException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { FileModel } from "../../DB/models/index.js";
import {
  authenticationMiddleware as authentication,
  resolvePrivateFilePath,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import { idSchema } from "../../schema/common/common.schema.js";

const router = Router();
router.use(authentication());

router.get("/:id", validation(idSchema), async (req, res) => {
  const file = await FileModel.findById(req.validated.params.id).lean();
  if (!file) throw NotFoundException({ message: "File not found" });

  // Tenant isolation check on private file downloads
  if (req.user.role === RoleEnum.SUPER_ADMIN) {
    if (file.category !== "subscription_voucher") {
      throw ForbiddenException({
        message: "Super Admin cannot access private pharmacy documents",
      });
    }
  } else if (String(file.ownerId) !== String(req.user.ownerId)) {
    throw ForbiddenException({ message: "Access to this file is denied" });
  }

  const fullPath = resolvePrivateFilePath(file);
  if (!existsSync(fullPath)) {
    throw NotFoundException({ message: "File missing on storage" });
  }

  res.setHeader("Content-Type", file.mimeType);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", "inline");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.sendFile(fullPath);
});

export default router;
