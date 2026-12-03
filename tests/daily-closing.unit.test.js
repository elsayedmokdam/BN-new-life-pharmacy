import test from "node:test";
import assert from "node:assert/strict";
import {
  createDailyClosingSchema,
  listDailyClosingsSchema,
  previewDailyClosingSchema,
} from "../src/schema/dailyClosing/dailyClosing.schema.js";
import {
  resolveDayWindow,
  serializeDailyClosingPreview,
  serializeDailyClosingRecord,
} from "../src/modules/dailyClosing/dailyClosing.service.js";
import { computeDailyClosingSummary } from "../src/modules/dailyClosing/dailyClosing.calc.js";

const BRANCH_ID = "64b64c4f5f1b2c0012345610";

test("dailyClosing schemas accept unified closingDate as well as backward-compatible date/businessDate aliases", () => {
  const preview = previewDailyClosingSchema("en");
  assert.equal(
    preview.safeParse({
      query: { branchId: BRANCH_ID, closingDate: "2026-12-03" },
      headers: {},
    }).success,
    true,
  );
  assert.equal(
    preview.safeParse({
      query: { branchId: BRANCH_ID, date: "2026-12-01", openingCashMinor: "50000" },
      headers: {},
    }).success,
    true,
  );

  const create = createDailyClosingSchema("en");
  assert.equal(
    create.safeParse({
      body: {
        branchId: BRANCH_ID,
        closingDate: "2026-12-03",
        actualCashMinor: 120000,
        idempotencyKey: "dc-test-1234",
      },
      headers: {},
    }).success,
    true,
  );
  assert.equal(
    create.safeParse({
      body: {
        branchId: BRANCH_ID,
        businessDate: "2026-12-03",
        actualCashMinor: 120000,
      },
      headers: {},
    }).success,
    true,
  );

  const list = listDailyClosingsSchema("en");
  assert.equal(
    list.safeParse({
      query: { branchId: BRANCH_ID, closingDate: "2026-12-03" },
      headers: {},
    }).success,
    true,
  );
  assert.equal(
    list.safeParse({
      query: { branchId: BRANCH_ID, businessDate: "2026-12-03" },
      headers: {},
    }).success,
    true,
  );
});

test("resolveDayWindow honors pharmacy timezone (Africa/Cairo) around midnight without off-by-one-day drift", () => {
  // Africa/Cairo in December is UTC+2 -> 2026-12-03 00:00 Cairo === 2026-12-02T22:00:00.000Z
  const win = resolveDayWindow("2026-12-03", "Africa/Cairo");
  assert.equal(win.businessDate, "2026-12-03");
  assert.equal(win.start.toISOString(), "2026-12-02T22:00:00.000Z");
  assert.equal(win.end.toISOString(), "2026-12-03T21:59:59.999Z");

  assert.throws(
    () => resolveDayWindow("2026-99-99", "Africa/Cairo"),
    /Invalid closing date/i,
  );
});

test("serializeDailyClosingPreview and serializeDailyClosingRecord expose flat frontend fields plus backward-compatible nested keys", () => {
  const summary = computeDailyClosingSummary({
    openingCashMinor: 50000,
    payments: [
      { kind: "sale", paymentMethod: "cash", amountMinor: 100000 },
      { kind: "sale", paymentMethod: "visa", amountMinor: 40000 },
      { kind: "customer_collection", paymentMethod: "cash", amountMinor: 20000 },
      { kind: "refund", paymentMethod: "cash", amountMinor: 10000 },
    ],
    totalSalesInvoicedMinor: 160000,
    unpaidTransferredToCustomerMinor: 20000,
    cashExpensesMinor: 15000,
    cashDepositsMinor: 5000,
    cashWithdrawalsMinor: 10000,
    actualCashMinor: 140000,
  });

  // Expected cash = 50000 + 100000 + 20000 + 5000 - 10000 - 15000 - 10000 = 140000
  assert.equal(summary.expectedCashMinor, 140000);
  assert.equal(summary.differenceMinor, 0);
  assert.equal(summary.discrepancyStatus, "balanced");
  // Net collected revenue excludes 20000 unpaid receivable: (100000+40000) + 20000 - 10000 = 150000
  assert.equal(summary.netDailyRevenueMinor, 150000);

  const preview = serializeDailyClosingPreview({
    branch: { _id: BRANCH_ID, name: "Main Branch" },
    businessDate: "2026-12-03",
    start: new Date("2026-12-02T22:00:00.000Z"),
    end: new Date("2026-12-03T21:59:59.999Z"),
    existingClosed: {
      _id: "64b64c4f5f1b2c0012345999",
      closingNumber: "CLS-2026-000001",
      businessDate: "2026-12-03",
      status: "closed",
    },
    summary,
  });

  // Flat fields expected by DailyClosingView.tsx
  assert.equal(preview.closingDate, "2026-12-03");
  assert.equal(preview.branchId, BRANCH_ID);
  assert.equal(preview.branchName, "Main Branch");
  assert.equal(preview.cashSalesMinor, 100000);
  assert.equal(preview.visaSalesMinor, 40000);
  assert.equal(preview.expectedCashMinor, 140000);
  assert.equal(preview.alreadyClosed, true);
  assert.equal(preview.existingClosingId, "64b64c4f5f1b2c0012345999");
  // Backward-compatible nested keys
  assert.equal(preview.summary.expectedCashMinor, 140000);
  assert.equal(preview.existingClosed.closingDate, "2026-12-03");

  const rec = serializeDailyClosingRecord({
    _id: "64b64c4f5f1b2c0012345999",
    businessDate: "2026-12-01",
    closingNumber: "CLS-2026-000001",
  });
  assert.equal(rec.closingDate, "2026-12-01");
  assert.equal(rec.businessDate, "2026-12-01");
});
