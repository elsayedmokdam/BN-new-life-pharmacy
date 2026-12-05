import { Router } from "express";
import { RoleEnum } from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  subscriptionGuardMiddleware as subscriptionGuard,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  approveAdjustmentSchema,
  createAdjustmentSchema,
  employeeStatementSchema,
  listAdjustmentsSchema,
  recordPayrollPaymentSchema,
  rejectOrReverseAdjustmentSchema,
  upsertSalarySchema,
} from "../../schema/payroll/payroll.schema.js";
import { resolveTenantBranding } from "../settings/branding.service.js";
import { buildEmployeeStatementPdf } from "./employeeStatement.pdf.js";
import {
  approveEmployeeAdjustment,
  createEmployeeAdjustment,
  getEmployeeFinancialStatement,
  listEmployeeAdjustments,
  listEmployeePayrollOverview,
  recordEmployeePayrollPayment,
  rejectEmployeeAdjustment,
  reverseEmployeeAdjustment,
  upsertEmployeeSalary,
} from "./payroll.service.js";

// Strictly OWNER ONLY: salaries, bonuses, deductions, and financial statements are confidential
const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER));

router.get("/employees", async (req, res) =>
  successResponse({
    res,
    data: await listEmployeePayrollOverview(req.query, req.user),
  }),
);

router.put(
  "/employees/:employeeId/salary",
  subscriptionGuard({ write: true }),
  validation(upsertSalarySchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Employee salary profile updated",
      data: await upsertEmployeeSalary(
        req.validated.params.employeeId,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.get(
  "/employees/:employeeId/statement",
  validation(employeeStatementSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await getEmployeeFinancialStatement(
        req.validated.params.employeeId,
        req.validated.query,
        req.user,
      ),
    }),
);

router.get(
  "/employees/:employeeId/statement/pdf",
  validation(employeeStatementSchema),
  async (req, res) => {
    const statement = await getEmployeeFinancialStatement(
      req.validated.params.employeeId,
      req.validated.query,
      req.user,
    );
    const branding = await resolveTenantBranding(req.user.ownerId, {
      includeLogoBuffer: true,
    });
    const buffer = await buildEmployeeStatementPdf({
      statement,
      settings: branding,
      user: req.user,
      lang: req.validated.query?.lang ?? "ar",
      from: req.validated.query?.from ?? null,
      to: req.validated.query?.to ?? null,
    });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="employee-statement-${req.validated.params.employeeId}.pdf"`,
    );
    return res.send(buffer);
  },
);

router.post(
  "/employees/:employeeId/payments",
  subscriptionGuard({ write: true }),
  validation(recordPayrollPaymentSchema),
  async (req, res) => {
    const result = await recordEmployeePayrollPayment(
      req.validated.params.employeeId,
      req.validated.body,
      req.user,
      req.ip,
    );
    return successResponse({
      res,
      status: result.duplicate ? 200 : 201,
      message: result.duplicate
        ? "Duplicate payroll payment ignored"
        : "Payroll payment recorded",
      data: result.payment,
    });
  },
);

router.get(
  "/adjustments",
  validation(listAdjustmentsSchema),
  async (req, res) =>
    successResponse({
      res,
      data: await listEmployeeAdjustments(req.validated.query, req.user),
    }),
);

router.post(
  "/adjustments",
  subscriptionGuard({ write: true }),
  validation(createAdjustmentSchema),
  async (req, res) => {
    const result = await createEmployeeAdjustment(
      req.validated.body,
      req.user,
      req.ip,
    );
    return successResponse({
      res,
      status: result.duplicate ? 200 : 201,
      message: "Employee adjustment submitted for approval",
      data: result.adjustment,
    });
  },
);

router.post(
  "/adjustments/:id/approve",
  subscriptionGuard({ write: true }),
  validation(approveAdjustmentSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Employee adjustment approved",
      data: await approveEmployeeAdjustment(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/adjustments/:id/reject",
  subscriptionGuard({ write: true }),
  validation(rejectOrReverseAdjustmentSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Employee adjustment rejected",
      data: await rejectEmployeeAdjustment(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

router.post(
  "/adjustments/:id/reverse",
  subscriptionGuard({ write: true }),
  validation(rejectOrReverseAdjustmentSchema),
  async (req, res) =>
    successResponse({
      res,
      message: "Employee adjustment reversed",
      data: await reverseEmployeeAdjustment(
        req.validated.params.id,
        req.validated.body,
        req.user,
        req.ip,
      ),
    }),
);

export default router;
