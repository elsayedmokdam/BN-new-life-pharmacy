import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import {
  buildMeta,
  parsePagination,
  resolvePeriod,
  successResponse,
} from "../../common/utils/index.js";
import { ActivityLogModel } from "../../DB/models/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import { listActivitySchema } from "../../schema/common/common.schema.js";

// READ ONLY & IMMUTABLE: Super Admin sees platform-level logs; Owner sees their tenant's logs.
const router = Router();
router.use(
  authentication(),
  authorization(RoleEnum.SUPER_ADMIN, RoleEnum.OWNER),
);

router.get("/", validation(listActivitySchema), async (req, res) => {
  const q = req.validated.query;
  const p = parsePagination(q, {
    sortable: ["createdAt", "action"],
    defaultSort: "createdAt:desc",
  });
  const filter = {};

  if (req.user.role === RoleEnum.OWNER) {
    filter.ownerId = req.user.ownerId;
  } else {
    // Super Admin sees platform-level & subscription/owner admin events without peeking at daily sales
    filter.entityType = {
      $in: [
        "user",
        "owner",
        "subscription_plan",
        "subscription",
        "platform_settings",
        "medicine",
      ],
    };
  }

  if (q.action) filter.action = q.action;
  if (q.entityType && req.user.role === RoleEnum.OWNER) {
    filter.entityType = q.entityType;
  }
  if (q.entityId) filter.entityId = q.entityId;
  if (q.branchId && req.user.role === RoleEnum.OWNER) {
    filter.branchId = q.branchId;
  }
  if (q.userId) filter.userId = q.userId;
  if (q.from || q.to) {
    const r = resolvePeriod({
      period: "custom",
      from: q.from ?? q.to,
      to: q.to ?? q.from,
    });
    filter.createdAt = { $gte: r.fromDate, $lte: r.toDate };
  }

  const [rows, total] = await Promise.all([
    ActivityLogModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("userId", "fullName email role")
      .populate("branchId", "name")
      .lean(),
    ActivityLogModel.countDocuments(filter),
  ]);

  const data = rows.map(({ userId, branchId, __v, ...r }) => ({
    ...r,
    user: userId
      ? {
          _id: userId._id,
          fullName: userId.fullName,
          email: userId.email,
          role: userId.role,
        }
      : undefined,
    branch: branchId ? { _id: branchId._id, name: branchId.name } : undefined,
  }));

  return successResponse({
    res,
    data: { count: data.length, data, meta: buildMeta({ ...p, total }) },
  });
});

export default router;
