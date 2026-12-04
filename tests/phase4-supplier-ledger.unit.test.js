import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SupplierLedgerTypeEnum } from "../src/common/enum/index.js";
import {
  computeRunningLedgerBalances,
  computeSupplierLedgerSummary,
} from "../src/modules/supplier/supplierLedger.service.js";
import { buildSupplierStatementPdf } from "../src/modules/supplier/supplierStatement.pdf.js";

describe("Phase 4 — Supplier Financial Ledger, Payments & Statement PDF", () => {
  it("computes accurate supplier payable summary with zero double-counting", () => {
    const entries = [
      {
        type: SupplierLedgerTypeEnum.PURCHASE_APPROVED,
        deltaMinor: 100_000, // 1,000 EGP purchase
        occurredAt: new Date("2026-06-01T10:00:00Z"),
      },
      {
        type: SupplierLedgerTypeEnum.PURCHASE_RETURN_APPROVED,
        deltaMinor: -20_000, // 200 EGP return (counted once, never doubled with SupplierCredit)
        occurredAt: new Date("2026-06-02T10:00:00Z"),
      },
      {
        type: SupplierLedgerTypeEnum.SUPPLIER_PAYMENT,
        deltaMinor: -50_000, // 500 EGP paid
        occurredAt: new Date("2026-06-03T10:00:00Z"),
      },
      {
        type: SupplierLedgerTypeEnum.SUPPLIER_PAYMENT_REVERSAL,
        deltaMinor: 10_000, // 100 EGP payment reversed
        occurredAt: new Date("2026-06-04T10:00:00Z"),
      },
    ];

    const summary = computeSupplierLedgerSummary(entries);
    assert.equal(summary.totalPurchasesMinor, 100_000);
    assert.equal(summary.totalReturnsMinor, 20_000);
    assert.equal(summary.totalPaidMinor, 40_000); // 50k - 10k reversal
    assert.equal(summary.outstandingPayableMinor, 40_000); // 100k - 20k - 40k

    const running = computeRunningLedgerBalances(entries, 5_000);
    assert.equal(running.openingBalanceMinor, 5_000);
    assert.equal(running.rows[0].runningBalanceMinor, 105_000);
    assert.equal(running.rows[1].runningBalanceMinor, 85_000);
    assert.equal(running.rows[2].runningBalanceMinor, 35_000);
    assert.equal(running.closingBalanceMinor, 45_000);
  });

  it("generates valid bilingual PDF buffers for Arabic (RTL) and English (LTR)", async () => {
    const ledger = {
      supplier: { name: "الشركة المتحدة للأدوية", phone: "01012345678" },
      summary: {
        openingBalanceMinor: 0,
        totalPurchasesMinor: 100_000,
        totalReturnsMinor: 20_000,
        totalCreditsMinor: 0,
        totalPaidMinor: 50_000,
        closingBalanceMinor: 30_000,
      },
      allRows: [
        {
          occurredAt: new Date("2026-06-01T10:00:00Z"),
          referenceNumber: "PUR-000001",
          type: SupplierLedgerTypeEnum.PURCHASE_APPROVED,
          description: "فاتورة شراء أدوية",
          debitMinor: 100_000,
          creditMinor: 0,
          runningBalanceMinor: 100_000,
        },
        {
          occurredAt: new Date("2026-06-03T10:00:00Z"),
          referenceNumber: "SPAY-000001",
          type: SupplierLedgerTypeEnum.SUPPLIER_PAYMENT,
          description: "تحويل بنكي",
          debitMinor: 0,
          creditMinor: 50_000,
          runningBalanceMinor: 50_000,
        },
      ],
    };

    const arBuf = await buildSupplierStatementPdf({
      ledger,
      settings: { pharmacyName: "صيدلية نيو لايف" },
      user: { fullName: "د. أحمد" },
      lang: "ar",
    });
    assert.ok(Buffer.isBuffer(arBuf) && arBuf.length > 500);
    assert.equal(arBuf.subarray(0, 4).toString(), "%PDF");

    const enBuf = await buildSupplierStatementPdf({
      ledger,
      settings: { pharmacyName: "New Life Pharmacy" },
      user: { fullName: "Dr. Ahmed" },
      lang: "en",
    });
    assert.ok(Buffer.isBuffer(enBuf) && enBuf.length > 500);
    assert.equal(enBuf.subarray(0, 4).toString(), "%PDF");
  });
});
