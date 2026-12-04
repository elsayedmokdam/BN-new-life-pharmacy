import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DeductionTreatmentEnum,
  EmployeeAdjustmentStatusEnum,
  EmployeeAdjustmentTypeEnum,
} from "../src/common/enum/index.js";
import {
  computeEmployeeCompensationSummary,
  computePayrollPayoutBreakdown,
} from "../src/modules/payroll/payroll.service.js";
import { buildEmployeeStatementPdf } from "../src/modules/payroll/employeeStatement.pdf.js";
import { assembleProfitMetrics } from "../src/modules/accounting/profit.service.js";

describe("Phase 5 — Payroll, Approvals, Employee PDF & 13-Metric Profit Report", () => {
  it("separates approved compensation, unpaid liabilities, and actual cash paid without double-counting", () => {
    const summary = computeEmployeeCompensationSummary({
      salaryProfile: { baseSalaryMinor: 600_000, salaryFrequency: "monthly" },
      adjustments: [
        {
          type: EmployeeAdjustmentTypeEnum.BONUS,
          amountMinor: 100_000,
          status: EmployeeAdjustmentStatusEnum.APPROVED,
        },
        {
          type: EmployeeAdjustmentTypeEnum.BONUS,
          amountMinor: 50_000,
          status: EmployeeAdjustmentStatusEnum.PENDING_APPROVAL,
        },
        {
          type: EmployeeAdjustmentTypeEnum.DEDUCTION,
          deductionTreatment: DeductionTreatmentEnum.SALARY_OFFSET,
          amountMinor: 30_000,
          status: EmployeeAdjustmentStatusEnum.APPROVED,
        },
        {
          type: EmployeeAdjustmentTypeEnum.DEDUCTION,
          deductionTreatment: DeductionTreatmentEnum.CASH_RECOVERY,
          amountMinor: 20_000,
          status: EmployeeAdjustmentStatusEnum.PAID,
        },
      ],
      payments: [
        {
          baseSalaryComponentMinor: 600_000,
          bonusesComponentMinor: 0,
          deductionsOffsetMinor: 0,
          netPaidMinor: 600_000,
        },
      ],
    });

    assert.equal(summary.currentBaseSalaryMinor, 600_000);
    assert.equal(summary.approvedBonusesMinor, 100_000); // pending bonus excluded!
    assert.equal(summary.unpaidApprovedBonusesMinor, 100_000);
    assert.equal(summary.approvedSalaryOffsetDeductionsMinor, 30_000);
    assert.equal(summary.approvedCashRecoveriesMinor, 20_000);
    assert.equal(summary.pendingApprovalsCount, 1);
    assert.equal(summary.totalCashPaidMinor, 600_000);
    assert.equal(summary.outstandingApprovedNetMinor, 70_000); // 100k - 30k
  });

  it("recognizes ONLY base salary expense at payout so approved bonuses are never double-counted", () => {
    const breakdown = computePayrollPayoutBreakdown({
      baseSalaryComponentMinor: 600_000,
      selectedAdjustments: [
        {
          type: EmployeeAdjustmentTypeEnum.BONUS,
          amountMinor: 100_000,
          status: EmployeeAdjustmentStatusEnum.APPROVED,
        },
        {
          type: EmployeeAdjustmentTypeEnum.DEDUCTION,
          deductionTreatment: DeductionTreatmentEnum.SALARY_OFFSET,
          amountMinor: 25_000,
          status: EmployeeAdjustmentStatusEnum.APPROVED,
        },
      ],
    });

    assert.equal(breakdown.baseSalaryComponentMinor, 600_000);
    assert.equal(breakdown.bonusesComponentMinor, 100_000);
    assert.equal(breakdown.deductionsOffsetMinor, 25_000);
    assert.equal(breakdown.netPaidMinor, 675_000); // 600k + 100k - 25k cash out
    assert.equal(breakdown.newSalaryExpenseMinor, 600_000); // bonus was already expensed on approval!
  });

  it("assembles all 13 distinct financial metrics cleanly while preserving legacy keys", () => {
    const report = assembleProfitMetrics({
      sales: {
        grossSalesMinor: 1_000_000,
        salesDiscountsMinor: 50_000,
        cashSalesMinor: 950_000,
        salesCogsMinor: 600_000,
        salesCount: 25,
      },
      returns: {
        cashRefundsMinor: 50_000,
        restockedCogsMinor: 30_000,
        returnsCount: 2,
      },
      purchases: { totalPurchasesMinor: 700_000, purchasesCount: 4 },
      expensesByGroup: {
        operating: 80_000,
        employee_compensation: 120_000,
        other: 15_000,
        count: 6,
      },
      inventoryLossesMinor: 10_000,
      supplierOutstandingLiabilitiesMinor: 250_000,
      employeeOutstandingLiabilitiesMinor: 40_000,
      pendingDeliveryCollectionsMinor: 75_000,
      pendingDeliveryCount: 3,
      cashMovements: {
        totalCashInMinor: 900_000,
        totalCashOutMinor: 400_000,
        salesCashInMinor: 820_000,
        collectionsCashInMinor: 80_000,
        supplierPaymentsOutMinor: 200_000,
        payrollOutMinor: 120_000,
        expensesCashOutMinor: 50_000,
        refundsCashOutMinor: 30_000,
      },
    });

    assert.equal(report.grossSalesMinor, 1_000_000);
    assert.equal(report.salesReturnsMinor, 50_000);
    assert.equal(report.netSalesRevenueMinor, 900_000);
    assert.equal(report.cogsMinor, 570_000);
    assert.equal(report.grossProfitMinor, 330_000);
    assert.equal(report.operatingExpensesMinor, 80_000);
    assert.equal(report.employeeCompensationExpensesMinor, 120_000);
    assert.equal(report.otherCashExpensesMinor, 15_000);
    assert.equal(report.totalExpensesMinor, 215_000);
    assert.equal(report.netOperatingProfitMinor, 105_000); // 330k - 215k - 10k
    assert.equal(report.netProfitMinor, 105_000);
    assert.equal(report.supplierOutstandingLiabilitiesMinor, 250_000);
    assert.equal(report.employeeOutstandingLiabilitiesMinor, 40_000);
    assert.equal(report.pendingDeliveryCollectionsMinor, 75_000);
    assert.equal(report.actualCashMovements.netCashFlowMinor, 500_000);
  });

  it("generates bilingual AR/EN Employee Financial Statement PDFs", async () => {
    const statement = {
      employee: { fullName: "محمد علي" },
      summary: {
        currentBaseSalaryMinor: 600_000,
        approvedBonusesMinor: 100_000,
        approvedSalaryOffsetDeductionsMinor: 25_000,
        totalCashPaidMinor: 675_000,
        outstandingApprovedNetMinor: 0,
      },
      adjustments: [
        {
          effectiveDate: new Date("2026-06-10"),
          type: "bonus",
          status: "paid",
          amountMinor: 100_000,
          reason: "مكافأة أداء متميز",
        },
      ],
      payments: [
        {
          paidAt: new Date("2026-06-30"),
          paymentNumber: "PAY-000001",
          baseSalaryComponentMinor: 600_000,
          bonusesComponentMinor: 100_000,
          deductionsOffsetMinor: 25_000,
          netPaidMinor: 675_000,
        },
      ],
    };

    const arBuf = await buildEmployeeStatementPdf({
      statement,
      settings: { businessName: "صيدلية نيو لايف" },
      user: { fullName: "المالك" },
      lang: "ar",
    });
    assert.ok(Buffer.isBuffer(arBuf) && arBuf.length > 500);
    assert.equal(arBuf.subarray(0, 4).toString(), "%PDF");

    const enBuf = await buildEmployeeStatementPdf({
      statement,
      settings: { businessName: "New Life Pharmacy" },
      user: { fullName: "Owner" },
      lang: "en",
    });
    assert.ok(Buffer.isBuffer(enBuf) && enBuf.length > 500);
    assert.equal(enBuf.subarray(0, 4).toString(), "%PDF");
  });
});
