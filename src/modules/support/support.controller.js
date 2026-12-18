import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { generateRateLimiter, successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  fileUploadMiddleware,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import { idSchema } from "../../schema/common/common.schema.js";
import {
  adminReplyTicketSchema,
  adminUpdateTicketSchema,
  createSupportTicketSchema,
  listSupportTicketsSchema,
  ownerReplyTicketSchema,
} from "../../schema/support/support.schema.js";
import { listHelpArticles } from "./help.service.js";
import {
  adminReplyTicket,
  adminUpdateTicket,
  createSupportTicket,
  getAdminTicketById,
  getOwnerTicketById,
  listAdminTickets,
  listOwnerTickets,
  ownerReplyTicket,
} from "./support.service.js";

const router = Router();
router.use(authentication());

const SUPPORT_ATTACHMENT_MIMES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
];

// Help Center articles (accessible to all authenticated roles, exempt from subscription guard)
router.get(
  "/help/articles",
  authorization(RoleEnum.SUPER_ADMIN, RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF),
  async (req, res) =>
    successResponse({
      res,
      data: await listHelpArticles({
        q: req.query.q,
        category: req.query.category,
      }),
    }),
);

// Owner Support Tickets
router.post(
  "/tickets",
  authorization(RoleEnum.OWNER),
  generateRateLimiter({
    ttl: 60,
    limit: 12,
    message: "Too many support tickets submitted. Please wait before trying again.",
  }),
  fileUploadMiddleware({
    fieldName: "attachment",
    allowedMimes: SUPPORT_ATTACHMENT_MIMES,
    required: false,
    maxMb: 5,
  }),
  validation(createSupportTicketSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Support ticket submitted",
      data: await createSupportTicket(
        req.validated.body,
        req.uploadedFile,
        req.user,
        req.ip,
      ),
    }),
);

router.get(
  "/tickets/my",
  authorization(RoleEnum.OWNER),
  validation(listSupportTicketsSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listOwnerTickets(req.user.ownerId, req.validated.query),
    }),
);

router.get(
  "/tickets/my/:id",
  authorization(RoleEnum.OWNER),
  validation(idSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getOwnerTicketById(req.validated.params.id, req.user.ownerId),
    }),
);

router.post(
  "/tickets/my/:id/reply",
  authorization(RoleEnum.OWNER),
  fileUploadMiddleware({
    fieldName: "attachment",
    allowedMimes: SUPPORT_ATTACHMENT_MIMES,
    required: false,
    maxMb: 5,
  }),
  validation(ownerReplyTicketSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Reply added",
      data: await ownerReplyTicket(
        req.validated.params.id,
        req.validated.body.message,
        req.uploadedFile,
        req.user,
        req.ip,
      ),
    }),
);

// Super Admin Support Management
router.get(
  "/tickets",
  authorization(RoleEnum.SUPER_ADMIN),
  validation(listSupportTicketsSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listAdminTickets(req.validated.query),
    }),
);

router.get(
  "/tickets/:id",
  authorization(RoleEnum.SUPER_ADMIN),
  validation(idSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getAdminTicketById(req.validated.params.id),
    }),
);

router.post(
  "/tickets/:id/reply",
  authorization(RoleEnum.SUPER_ADMIN),
  fileUploadMiddleware({
    fieldName: "attachment",
    allowedMimes: SUPPORT_ATTACHMENT_MIMES,
    required: false,
    maxMb: 5,
  }),
  validation(adminReplyTicketSchema),
  async (req, res) =>
    successResponse({
      res,
      message: req.validated.body.isInternal
        ? "Internal note added"
        : "Support reply sent",
      data: await adminReplyTicket(
        req.validated.params.id,
        req.validated.body,
        req.uploadedFile,
        req.user,
        req.ip,
      ),
    }),
);

router.patch(
  "/tickets/:id",
  authorization(RoleEnum.SUPER_ADMIN),
  validation(adminUpdateTicketSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Support ticket updated",
      data: await adminUpdateTicket(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

export default router;
