import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  fileUploadMiddleware,
  requirePermission,
  subscriptionGuardMiddleware as subscriptionGuard,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  createExpenseCategorySchema,
  createExpenseSchema,
  listExpensesSchema,
  updateExpenseCategorySchema,
  updateExpenseSchema,
  voidExpenseSchema,
} from "../../schema/expense/expense.schema.js";
import {
  createCategory,
  createExpense,
  listCategories,
  listExpenses,
  updateCategory,
  updateExpense,
  voidExpense,
} from "./expense.service.js";

const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER, RoleEnum.BRANCH_ADMIN, RoleEnum.STAFF));

router.get("/categories", async (req, res) =>
  successResponse({ res, data: await listCategories(req.user) }),
);

router.post(
  "/categories",
  authorization(RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  validation(createExpenseCategorySchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Expense category created",
      data: await createCategory(req.validated.body, req.user),
    }),
);

router.patch(
  "/categories/:id",
  authorization(RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  validation(updateExpenseCategorySchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Expense category updated",
      data: await updateCategory(
        req.validated.params.id,
        req.validated.body,
        req.user,
      ),
    }),
);

// Owner-only expense reports/list
router.get(
  "/",
  authorization(RoleEnum.OWNER),
  validation(listExpensesSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listExpenses(req.validated.query, req.user),
    }),
);

router.post(
  "/",
  subscriptionGuard({ write: true }),
  requirePermission("canRecordDrawerExpenses"),
  fileUploadMiddleware({ fieldName: "receipt", required: false }),
  validation(createExpenseSchema),
  async (req, res) =>
    successResponse({
      res,
      status: 201,
      message: "Cash expense recorded",
      data: await createExpense(
        req.validated.body,
        req.uploadedFile,
        req.user,
        req.ip,
      ),
    }),
);

router.patch(
  "/:id",
  authorization(RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  validation(updateExpenseSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Expense updated",
      data: await updateExpense(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/:id/void",
  authorization(RoleEnum.OWNER),
  subscriptionGuard({ write: true }),
  validation(voidExpenseSchema),
  async (req, res) => {
    await voidExpense(
      req.validated.params.id,
      req.validated.body,
      req.user,
      req.ip,
    );
    return successResponse({ res, message: "Expense voided" });
  },
);

export default router;
