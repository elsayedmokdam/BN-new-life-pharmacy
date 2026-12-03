import { Router } from "express";
import { NotFoundException } from "../../common/exceptions/index.js";
import {
  buildMeta,
  parsePagination,
  successResponse,
} from "../../common/utils/index.js";
import { NotificationModel } from "../../DB/models/index.js";
import {
  authenticationMiddleware as authentication,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  idSchema,
  listNotificationsSchema,
} from "../../schema/common/common.schema.js";

const router = Router();
router.use(authentication());

router.get("/", validation(listNotificationsSchema), async (req, res) => {
  const q = req.validated.query;
  const p = parsePagination(q, {
    sortable: ["createdAt"],
    defaultSort: "createdAt:desc",
  });
  const filter = {
    userId: req.user._id,
    ...(q.unread === "true" ? { isRead: false } : {}),
    ...(q.status ? { status: q.status } : {}),
    ...(q.type ? { type: q.type } : {}),
  };
  const [data, total, unreadCount] = await Promise.all([
    NotificationModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .lean(),
    NotificationModel.countDocuments(filter),
    NotificationModel.countDocuments({ userId: req.user._id, isRead: false }),
  ]);
  return successResponse({
    res,
    data: {
      count: data.length,
      data,
      meta: { ...buildMeta({ ...p, total }), unreadCount },
    },
  });
});

router.patch("/read-all", async (req, res) => {
  await NotificationModel.updateMany(
    { userId: req.user._id, isRead: false },
    { isRead: true },
  );
  return successResponse({ res, message: "All notifications marked as read" });
});

router.patch("/:id/read", validation(idSchema), async (req, res) => {
  const n = await NotificationModel.findOneAndUpdate(
    { _id: req.validated.params.id, userId: req.user._id },
    { isRead: true },
    { new: true },
  ).lean();
  if (!n) throw NotFoundException({ message: "Notification not found" });
  return successResponse({ res, data: n });
});

router.patch("/:id/resolve", validation(idSchema), async (req, res) => {
  const n = await NotificationModel.findOneAndUpdate(
    { _id: req.validated.params.id, userId: req.user._id },
    { status: "resolved", resolvedAt: new Date(), isRead: true },
    { new: true },
  ).lean();
  if (!n) throw NotFoundException({ message: "Notification not found" });
  return successResponse({ res, data: n });
});

export default router;
