import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { ActivityLogModel, PharmacyStockModel } from "../src/DB/models/index.js";
import { whatsappOutbox } from "../src/modules/whatsapp/whatsapp.provider.js";
import {
  api,
  authed,
  createSuperAdmin,
  loginAs,
  PASSWORD,
  setupDb,
  teardownDb,
} from "./_helpers.js";

let SA;
let OWNER_A;
let OWNER_B;
let STAFF_A;
let planId;
let branchA1;
let branchA2;
let branchB1;
let supplierA;
let medPanadol;
let shiftA1;
let saleA1;

before(async () => {
  await setupDb();
  await createSuperAdmin();
  SA = authed(await loginAs("superadmin@newlife.test"));
});

after(teardownDb);

test("1. Super Admin manages plans, creates Owners with cash-only subscription, and cannot access pharmacy financials", async () => {
  const planRes = await SA.post("/subscriptions/plans").send({
    name: "Chain Pro",
    code: "PRO",
    priceMinor: 400000,
    durationDays: 30,
    maxBranches: 2,
    maxStaff: 5,
    monthlyOcrQuota: 50,
    monthlyWhatsappQuota: 50,
    features: { ocr: true, whatsapp: true, multiBranchAnalytics: true },
  });
  assert.equal(planRes.status, 201, JSON.stringify(planRes.body));
  planId = planRes.body.data._id;

  const o1 = await SA.post("/owners").send({
    fullName: "Dr. Ahmed Owner",
    email: "owner.a@newlife.test",
    phone: "+201001112222",
    password: PASSWORD,
    confirmPassword: PASSWORD,
    businessName: "Newlife Cairo",
    planId,
    cashCollectedMinor: 400000,
    paymentMethod: "cash",
    referenceNote: "Cash handed at office",
  });
  assert.equal(o1.status, 201, JSON.stringify(o1.body));
  assert.equal(o1.body.data.cashCollection.paymentMethod, "cash");
  assert.ok(o1.body.data.cashCollection.receiptNumber.startsWith("SUB-RCP-"));

  const o2 = await SA.post("/owners").send({
    fullName: "Dr. Mona Owner",
    email: "owner.b@newlife.test",
    phone: "+201003334444",
    password: PASSWORD,
    confirmPassword: PASSWORD,
    businessName: "Mona Pharmacy",
    planId,
    cashCollectedMinor: 400000,
    paymentMethod: "cash",
  });
  assert.equal(o2.status, 201);

  // Super Admin dashboard works and does NOT expose pharmacy sales/profits
  const dash = await SA.get("/dashboard/admin");
  assert.equal(dash.status, 200);
  assert.equal(dash.body.data.owners.total, 2);

  // Super Admin blocked from pharmacy financial reports & POS
  assert.equal((await SA.get("/reports/profit")).status, 403);
  assert.equal((await SA.get("/sales")).status, 403);

  OWNER_A = authed(await loginAs("owner.a@newlife.test"));
  OWNER_B = authed(await loginAs("owner.b@newlife.test"));

  // Owner cannot create another owner (BR-01)
  assert.equal((await OWNER_A.post("/owners").send({})).status, 403);
});

test("2. Multi-branch limits, staff M:N assignments, and strict cross-tenant isolation", async () => {
  const b1 = await OWNER_A.post("/branches").send({
    name: "Maadi Branch",
    address: "12 Street 9, Maadi",
    phone: "+20223581111",
  });
  assert.equal(b1.status, 201);
  branchA1 = b1.body.data;

  const b2 = await OWNER_A.post("/branches").send({
    name: "Nasr City Branch",
    address: "45 Abbas El Akkad",
    phone: "+20222741111",
  });
  assert.equal(b2.status, 201);
  branchA2 = b2.body.data;

  // Plan maxBranches is 2 -> 3rd branch blocked
  const b3 = await OWNER_A.post("/branches").send({
    name: "Heliopolis Branch",
    address: "10 Merghany",
    phone: "+20224141111",
  });
  assert.equal(b3.status, 403);

  const ob1 = await OWNER_B.post("/branches").send({
    name: "Alexandria Main",
    address: "Stanley",
    phone: "+2035451111",
  });
  assert.equal(ob1.status, 201);
  branchB1 = ob1.body.data;

  // Cross-tenant branch isolation check
  assert.equal((await OWNER_A.get(`/branches/${branchB1._id}`)).status, 404);

  // Create Staff assigned ONLY to branchA1 (with returns permission enabled)
  const st = await OWNER_A.post("/staff").send({
    fullName: "Karim Cashier",
    email: "staff.a@newlife.test",
    phone: "+201099988877",
    password: PASSWORD,
    confirmPassword: PASSWORD,
    branchIds: [branchA1._id],
    permissions: {
      canProcessReturns: true,
      canApplyDiscounts: true,
      maxDiscountBps: 1000,
      canRecordDrawerExpenses: true,
    },
  });
  assert.equal(st.status, 201, JSON.stringify(st.body));
  STAFF_A = authed(await loginAs("staff.a@newlife.test"));

  // Staff sees ONLY branchA1 in /branches
  const staffBranches = await STAFF_A.get("/branches");
  assert.equal(staffBranches.status, 200);
  assert.equal(staffBranches.body.data.data.length, 1);
  assert.equal(staffBranches.body.data.data[0]._id, branchA1._id);

  // Staff blocked from unassigned branchA2 & cross-tenant branchB1
  assert.equal((await STAFF_A.get(`/branches/${branchA2._id}`)).status, 403);
  assert.equal((await STAFF_A.get(`/branches/${branchB1._id}`)).status, 403);
});

test("3. Medicines, Suppliers, Purchase Approval Gate (BR-08), WAC & FEFO Batches", async () => {
  const sup = await OWNER_A.post("/suppliers").send({
    name: "Ibnsina Pharma",
    phone: "+20219019",
  });
  assert.equal(sup.status, 201);
  supplierA = sup.body.data;

  const med = await OWNER_A.post("/medicines").send({
    brandName: "Panadol Extra 500mg",
    genericName: "Paracetamol + Caffeine",
    barcode: "6221000111222",
    alternativeBarcodes: ["6221000111999"],
    activeIngredient: "Paracetamol",
    concentration: "500mg",
    dosageForm: "Tablets",
    defaultPurchasePriceMinor: 8000,
    defaultSellingPriceMinor: 12000,
  });
  assert.equal(med.status, 201, JSON.stringify(med.body));
  medPanadol = med.body.data;

  // Alternative barcode lookup works & Staff never sees defaultPurchasePriceMinor
  const staffLookup = await STAFF_A.get(
    `/medicines/lookup?barcode=6221000111999&branchId=${branchA1._id}`,
  );
  assert.equal(staffLookup.status, 200);
  assert.equal(staffLookup.body.data.length, 1);
  assert.equal(staffLookup.body.data[0].defaultPurchasePriceMinor, undefined);

  // Create Purchase Draft with 2 batches (early expiry & later expiry) + bonus + discount
  const soon = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const later = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);
  const pur = await OWNER_A.post("/purchases").send({
    branchId: branchA1._id,
    supplierId: supplierA._id,
    supplierInvoiceNumber: "IBN-7788",
    invoiceDate: new Date().toISOString().slice(0, 10),
    source: "manual",
    items: [
      {
        medicineId: medPanadol._id,
        quantity: 10,
        bonusQuantity: 2,
        unitPurchasePriceMinor: 10000, // 100.00
        discountType: "percent",
        discountValue: 1000, // 10% -> net 900.00 / 12 = 75.00
        sellingPriceMinor: 12000,
        batchNumber: "B-SOON",
        expiryDate: soon,
      },
      {
        medicineId: medPanadol._id,
        quantity: 8,
        bonusQuantity: 0,
        unitPurchasePriceMinor: 10000, // net 800.00 / 8 = 100.00 -> combined WAC = 1700/20 = 85.00
        discountType: "percent",
        discountValue: 0,
        sellingPriceMinor: 12000,
        batchNumber: "B-LATER",
        expiryDate: later,
      },
    ],
  });
  assert.equal(pur.status, 201, JSON.stringify(pur.body));
  assert.equal(pur.body.data.status, "draft");

  // BR-08: Draft purchase MUST NOT update inventory!
  const beforeApproveStock = await PharmacyStockModel.findOne({
    branchId: branchA1._id,
    medicineId: medPanadol._id,
  }).lean();
  assert.equal(beforeApproveStock, null);

  // Staff without canApprovePurchases gets 403
  assert.equal(
    (await STAFF_A.post(`/purchases/${pur.body.data._id}/approve`).send({})).status,
    403,
  );

  // Owner approves -> batches + WAC updated atomically
  const approved = await OWNER_A.post(
    `/purchases/${pur.body.data._id}/approve`,
  ).send({});
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.data.status, "approved");

  const stock = await PharmacyStockModel.findOne({
    branchId: branchA1._id,
    medicineId: medPanadol._id,
  }).lean();
  assert.equal(stock.availableQuantity, 20);
  assert.equal(stock.weightedAvgCostMinor, 8500);

  // Cross-branch availability works for Staff without cost leakage (BR-06)
  const avail = await STAFF_A.get(`/inventory/availability?barcode=6221000111222`);
  assert.equal(avail.status, 200);
  assert.equal(avail.body.data[0].totalAcrossBranches, 20);
  assert.equal(JSON.stringify(avail.body).includes("weightedAvgCostMinor"), false);
});

test("4. Cash-Only POS (FEFO deduction, non-cash rejected), Cash Returns, Expenses & Blind Cash Handover", async () => {
  // Cannot sell without an open shift
  const noShift = await STAFF_A.post("/sales").send({
    branchId: branchA1._id,
    items: [{ medicineId: medPanadol._id, quantity: 1 }],
    paymentMethod: "cash",
    cashReceivedMinor: 12000,
  });
  assert.equal(noShift.status, 400);

  // Staff opens shift with 1000.00 EGP
  const sh = await STAFF_A.post("/shifts/open").send({
    branchId: branchA1._id,
    openingCashMinor: 100000,
  });
  assert.equal(sh.status, 201, JSON.stringify(sh.body));
  shiftA1 = sh.body.data;
  // Blind shift: staff does NOT see cash totals
  assert.equal(shiftA1.cashSalesTotalMinor, undefined);

  // Reject non-cash payment method (BR-21)
  const cardSale = await STAFF_A.post("/sales").send({
    branchId: branchA1._id,
    items: [{ medicineId: medPanadol._id, quantity: 1 }],
    paymentMethod: "card",
    cashReceivedMinor: 12000,
  });
  assert.equal(cardSale.status, 400);

  // Reject insufficient cash
  const lowCash = await STAFF_A.post("/sales").send({
    branchId: branchA1._id,
    items: [{ medicineId: medPanadol._id, quantity: 2 }],
    paymentMethod: "cash",
    cashReceivedMinor: 20000,
  });
  assert.equal(lowCash.status, 400);

  // Valid Cash Sale of 14 units -> FEFO consumes all 12 of B-SOON + 2 of B-LATER!
  const saleRes = await STAFF_A.post("/sales").send({
    branchId: branchA1._id,
    items: [{ medicineId: medPanadol._id, quantity: 14 }],
    paymentMethod: "cash",
    cashReceivedMinor: 200000, // 2000.00 paid for 14*120=1680.00 -> change 320.00
  });
  assert.equal(saleRes.status, 201, JSON.stringify(saleRes.body));
  saleA1 = saleRes.body.data;
  assert.equal(saleA1.totalMinor, 168000);
  assert.equal(saleA1.changeReturnedMinor, 32000);
  assert.equal(saleA1.items[0].batchAllocations.length, 2);
  assert.equal(saleA1.items[0].batchAllocations[0].batchNumber, "B-SOON");
  assert.equal(saleA1.items[0].batchAllocations[0].quantity, 12);
  assert.equal(saleA1.items[0].batchAllocations[1].batchNumber, "B-LATER");
  assert.equal(saleA1.items[0].batchAllocations[1].quantity, 2);
  // Staff response NEVER exposes COGS or gross profit
  assert.equal(saleA1.totalCogsMinor, undefined);
  assert.equal(saleA1.grossProfitMinor, undefined);

  // Reject overselling (only 6 remaining)
  const overSell = await STAFF_A.post("/sales").send({
    branchId: branchA1._id,
    items: [{ medicineId: medPanadol._id, quantity: 7 }],
    paymentMethod: "cash",
    cashReceivedMinor: 100000,
  });
  assert.equal(overSell.status, 400);

  // Cash-Only Partial Return: 1 sellable + 1 damaged (refund = 2 * 120.00 = 240.00)
  const retRes = await STAFF_A.post("/sales/returns").send({
    salesInvoiceId: saleA1._id,
    items: [
      {
        salesInvoiceItemId: saleA1.items[0]._id,
        quantity: 1,
        condition: "sellable",
      },
      {
        salesInvoiceItemId: saleA1.items[0]._id,
        quantity: 1,
        condition: "damaged",
      },
    ],
    paymentMethod: "cash",
    reason: "Customer returned 2 boxes, 1 damaged",
  });
  assert.equal(retRes.status, 201, JSON.stringify(retRes.body));
  assert.equal(retRes.body.data.totalRefundMinor, 24000);

  // Only the 1 sellable box restocked (6 + 1 = 7)
  const afterRetStock = await PharmacyStockModel.findOne({
    branchId: branchA1._id,
    medicineId: medPanadol._id,
  }).lean();
  assert.equal(afterRetStock.availableQuantity, 7);

  // Drawer Cash Expense: 40.00 EGP
  const cats = await OWNER_A.get("/expenses/categories");
  const opCat = cats.body.data[0];
  const expRes = await STAFF_A.post("/expenses").send({
    branchId: branchA1._id,
    categoryId: opCat._id,
    amountMinor: 4000,
    expenseDate: new Date().toISOString().slice(0, 10),
    paidFromDrawer: true,
    paymentMethod: "cash",
    description: "Cleaning supplies",
  });
  assert.equal(expRes.status, 201, JSON.stringify(expRes.body));

  // BLIND CASH HANDOVER:
  // Expected = 1000.00 + 1680.00 - 240.00 - 40.00 = 2400.00 (240000 minor)
  // Staff submits actual 2380.00 (shortage -20.00)
  const hoRes = await STAFF_A.post(`/shifts/${shiftA1._id}/handover`).send({
    actualCashMinor: 238000,
    notes: "End of morning shift",
  });
  assert.equal(hoRes.status, 200, JSON.stringify(hoRes.body));
  // CRITICAL BR-11: Staff MUST NOT see expectedCashMinor, differenceMinor, or discrepancyStatus!
  assert.equal(hoRes.body.data.expectedCashMinor, undefined);
  assert.equal(hoRes.body.data.differenceMinor, undefined);
  assert.equal(hoRes.body.data.discrepancyStatus, undefined);
  assert.equal(hoRes.body.data.status, "submitted");

  // Staff CANNOT access owner handovers report (BR-12)
  assert.equal((await STAFF_A.get("/shifts/handovers")).status, 403);

  // Owner sees full reconciliation!
  const ownerHo = await OWNER_A.get("/shifts/handovers");
  assert.equal(ownerHo.status, 200);
  const ho = ownerHo.body.data.data[0];
  assert.equal(ho.expectedCashMinor, 240000);
  assert.equal(ho.actualCashMinor, 238000);
  assert.equal(ho.differenceMinor, -2000);
  assert.equal(ho.discrepancyStatus, "shortage");
});

test("5. Owner P&L, PDF/Excel Exports, Staff RBAC, Stock Reset, WhatsApp & Immutable Audit Logs", async () => {
  // Staff blocked from all financial reports & owner dashboard & audit logs & stock reset
  assert.equal((await STAFF_A.get("/reports/profit")).status, 403);
  assert.equal((await STAFF_A.get("/dashboard/owner")).status, 403);
  assert.equal((await STAFF_A.get("/activity-logs")).status, 403);
  assert.equal(
    (
      await STAFF_A.post("/inventory/reset").send({
        scope: "branch",
        branchId: branchA1._id,
        confirmText: "RESET INVENTORY",
        password: PASSWORD,
        reason: "Unauthorized attempt",
      })
    ).status,
    403,
  );

  // Owner P&L math verification:
  // Cash Sales = 1680.00, Refunds = 240.00 -> Net Sales = 1440.00 (144000)
  // Sale COGS = 14 * 85.00 = 1190.00, Restocked Sellable Return COGS = 1 * 85.00 = 85.00 -> Net COGS = 1105.00 (110500)
  // Gross Profit = 1440.00 - 1105.00 = 335.00 (33500)
  // Expenses = 40.00 (4000) -> Net Profit = 295.00 (29500)
  const pnl = await OWNER_A.get("/reports/profit?period=this_month");
  assert.equal(pnl.status, 200, JSON.stringify(pnl.body));
  assert.equal(pnl.body.data.summary.netSalesRevenueMinor, 144000);
  assert.equal(pnl.body.data.summary.cogsMinor, 110500);
  assert.equal(pnl.body.data.summary.grossProfitMinor, 33500);
  assert.equal(pnl.body.data.summary.totalExpensesMinor, 4000);
  assert.equal(pnl.body.data.summary.netProfitMinor, 29500);

  // Unified Arabic PDF & Excel exports succeed
  const pdf = await OWNER_A.get("/reports/export/pdf?report=profit&lang=ar");
  assert.equal(pdf.status, 200);
  assert.match(pdf.headers["content-type"], /application\/pdf/);

  const xlsx = await OWNER_A.get("/reports/export/excel?report=handovers&lang=ar");
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.headers["content-type"], /spreadsheetml/);

  // WhatsApp settings & dead-stock digest test
  const waSet = await OWNER_A.patch("/whatsapp/settings").send({
    whatsappEnabled: true,
    whatsappPhone: "+201001112222",
    whatsappFrequency: "daily",
  });
  assert.equal(waSet.status, 200);
  const waSend = await OWNER_A.post("/whatsapp/send-dead-stock-now").send({});
  assert.equal(waSend.status, 200);
  assert.ok(whatsappOutbox.length >= 1);

  // Owner Stock Reset with double confirmation + password
  const reset = await OWNER_A.post("/inventory/reset").send({
    scope: "branch",
    branchId: branchA1._id,
    confirmText: "RESET INVENTORY",
    password: PASSWORD,
    reason: "Annual physical count reset",
  });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.data.totalUnitsReset, 7);

  // Audit logs immutable & tenant-scoped
  const logsA = await OWNER_A.get("/activity-logs");
  assert.equal(logsA.status, 200);
  assert.ok(logsA.body.data.data.length > 0);
  await assert.rejects(
    () => ActivityLogModel.deleteMany({}),
    /immutable/,
  );
});
