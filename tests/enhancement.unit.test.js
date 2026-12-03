import test from "node:test";
import assert from "node:assert/strict";
import { parseEgDrugsRecords } from "../src/modules/catalog/catalog.parser.js";
import { pickAvailableCustomerCode } from "../src/modules/customer/customerCode.util.js";
import { computeSaleSettlement } from "../src/modules/sale/payment.calc.js";
import { computeDailyClosingSummary } from "../src/modules/dailyClosing/dailyClosing.calc.js";
import {
  buildDailyClosingPdf,
  buildSalesInvoicePdf,
  buildSalesReturnPdf,
} from "../src/modules/sale/invoice.pdf.js";

test("catalog parser: detects checksums, duplicate barcodes, and preserves original fields", () => {
  const sample = [
    {
      id: "1",
      name: "Panadol Extra 24 tabs",
      arabic: "بنادول إكسترا 24 قرص",
      active: "Paracetamol + Caffeine",
      company: "GSK",
      price: "45.5",
      oldprice: "38",
      barcode: "6221048001235", // invalid or valid checksum tested automatically
      slug: "panadol-extra",
      units: "2",
      description: "Analgesic",
      uses: "Pain relief",
      barcode_valid: "1",
    },
    {
      id: "2",
      name: "Panadol Advance 24 tabs",
      arabic: "بنادول أدفانس 24 قرص",
      active: "Paracetamol",
      company: "GSK",
      price: "39",
      oldprice: "30",
      barcode: "4006381333931", // valid EAN-13
      slug: "panadol-advance",
      units: "2",
      description: "",
      uses: "",
      barcode_valid: "1",
    },
    {
      id: "3",
      name: "Panadol Advance Duplicate Barcode Variant",
      arabic: "بنادول أدفانس عبوة قديمة",
      active: "Paracetamol",
      company: "GSK",
      price: "35",
      oldprice: "28",
      barcode: "4006381333931", // intentional duplicate barcode
      slug: "panadol-advance-old",
      units: "2",
      description: "",
      uses: "",
      barcode_valid: "1",
    },
    {
      id: "4",
      name: "No Barcode Syrup",
      arabic: "شراب بدون باركود",
      active: "Ambroxol",
      company: "Pharco",
      price: "25",
      oldprice: "20",
      barcode: "",
      slug: "no-barcode-syrup",
      units: "1",
      description: "",
      uses: "",
      barcode_valid: "0",
    },
  ];

  const { docs, report } = parseEgDrugsRecords(sample, "eg_drugs.json");
  assert.equal(report.totalRecords, 4);
  assert.equal(report.recordsWithBarcode, 3);
  assert.equal(report.duplicateBarcodeValues, 1);
  assert.equal(report.recordsSharingDuplicateBarcode, 2);
  assert.equal(docs.length, 4);

  const dupDocs = docs.filter((d) => d.barcode === "4006381333931");
  assert.equal(dupDocs.length, 2);
  assert.equal(dupDocs[0].hasDuplicateBarcode, true);
  assert.equal(dupDocs[1].hasDuplicateBarcode, true);
  assert.equal(dupDocs[0].barcodeChecksumValid, true);
  assert.equal(dupDocs[0].referencePriceMinor, 3900);
});

test("customer code allocator: unique random 3-digit (100-999) and graceful 4-digit spillover when all 900 used", () => {
  const used = new Set();
  for (let i = 0; i < 50; i++) {
    const res = pickAvailableCustomerCode(used);
    assert.equal(res.tier, "3digit");
    assert.match(res.code, /^[1-9]\d{2}$/);
    assert.equal(used.has(res.code), false);
    used.add(res.code);
  }

  // Exhaust all 900 3-digit codes (100..999)
  const full3Digit = new Set();
  for (let n = 100; n <= 999; n++) full3Digit.add(String(n));

  const overflow = pickAvailableCustomerCode(full3Digit);
  assert.equal(overflow.tier, "overflow_4digit");
  assert.match(overflow.code, /^[1-9]\d{3}$/);
});

test("sale settlement: Example A (partial payment -> customer debt -20 EGP)", () => {
  // Invoice 100 EGP (10000 minor), Customer pays 80 EGP (8000 minor) -> Balance -20 EGP (-2000 minor)
  const s = computeSaleSettlement({
    totalMinor: 10000,
    payments: [{ paymentMethod: "cash", amountMinor: 8000 }],
    hasCustomer: true,
    customerBalanceMinor: 0,
    allowPartialPayment: true,
  });
  assert.equal(s.paymentStatus, "partial");
  assert.equal(s.paidMinor, 8000);
  assert.equal(s.unpaidMinor, 2000);
  assert.equal(s.newCustomerBalanceMinor, -2000);
  assert.equal(s.netCashInDrawerMinor, 8000);
});

test("sale settlement: Example B (overpayment transferred to credit -> +50 EGP)", () => {
  // Invoice 100 EGP, Customer pays 150 EGP -> +50 EGP credit
  const s = computeSaleSettlement({
    totalMinor: 10000,
    payments: [{ paymentMethod: "cash", amountMinor: 15000 }],
    hasCustomer: true,
    customerBalanceMinor: 0,
    transferOverpaymentToCredit: true,
  });
  assert.equal(s.paymentStatus, "paid");
  assert.equal(s.paidMinor, 10000);
  assert.equal(s.overpaymentCreditMinor, 5000);
  assert.equal(s.changeReturnedMinor, 0);
  assert.equal(s.newCustomerBalanceMinor, 5000);
  assert.equal(s.netCashInDrawerMinor, 15000);
});

test("sale settlement: Example C (using +50 EGP credit on 120 EGP invoice -> pays 70 EGP)", () => {
  const s = computeSaleSettlement({
    totalMinor: 12000,
    payments: [{ paymentMethod: "visa", amountMinor: 7000 }],
    hasCustomer: true,
    customerBalanceMinor: 5000,
    applyCustomerCredit: true,
  });
  assert.equal(s.paymentStatus, "paid");
  assert.equal(s.creditAppliedMinor, 5000);
  assert.equal(s.paidMinor, 7000);
  assert.equal(s.unpaidMinor, 0);
  assert.equal(s.newCustomerBalanceMinor, 0);
  assert.equal(s.netCashInDrawerMinor, 0); // Visa never enters cash drawer!
});

test("sale settlement: mixed split payment (500 Cash + 300 Wallet + 200 Visa = 1000 EGP)", () => {
  const s = computeSaleSettlement({
    totalMinor: 100000,
    payments: [
      { paymentMethod: "cash", amountMinor: 50000 },
      { paymentMethod: "wallet", amountMinor: 30000, referenceNumber: "VF-991" },
      { paymentMethod: "visa", amountMinor: 20000, referenceNumber: "POS-442" },
    ],
    hasCustomer: false,
  });
  assert.equal(s.paymentSummaryMethod, "mixed");
  assert.equal(s.paymentStatus, "paid");
  assert.equal(s.paidMinor, 100000);
  assert.equal(s.recordedPayments.length, 3);
  assert.equal(s.netCashInDrawerMinor, 50000); // Only cash enters physical drawer!
});

test("sale settlement: walk-in customer cannot leave unpaid balance on account", () => {
  assert.throws(
    () =>
      computeSaleSettlement({
        totalMinor: 10000,
        payments: [{ paymentMethod: "cash", amountMinor: 5000 }],
        hasCustomer: false,
        allowPartialPayment: true,
      }),
    /customer must be linked/i,
  );
});

test("daily closing calculator: strictly isolates physical cash drawer from wallet/bank/visa & excludes unpaid receivables", () => {
  const summary = computeDailyClosingSummary({
    openingCashMinor: 100000, // 1,000 EGP
    payments: [
      { kind: "sale", paymentMethod: "cash", amountMinor: 50000 },
      { kind: "sale", paymentMethod: "wallet", amountMinor: 30000 },
      { kind: "sale", paymentMethod: "bank_transfer", amountMinor: 40000 },
      { kind: "sale", paymentMethod: "visa", amountMinor: 20000 },
      { kind: "customer_collection", paymentMethod: "cash", amountMinor: 15000 },
      { kind: "customer_collection", paymentMethod: "wallet", amountMinor: 10000 },
      { kind: "refund", paymentMethod: "cash", amountMinor: 5000 },
      { kind: "refund", paymentMethod: "visa", amountMinor: 2000 },
    ],
    totalSalesInvoicedMinor: 165000, // includes 250 EGP unpaid on account
    unpaidTransferredToCustomerMinor: 25000,
    cashExpensesMinor: 10000,
    actualCashMinor: 148000,
  });

  // Expected physical cash: 1000 + 500 (cash sale) + 150 (cash collection) - 50 (cash refund) - 100 (expense) = 1500 EGP
  assert.equal(summary.expectedCashMinor, 150000);
  assert.equal(summary.differenceMinor, -2000); // 1480 - 1500 = -20 EGP shortage
  assert.equal(summary.discrepancyStatus, "shortage");

  // Non-cash breakdown tracked separately
  assert.equal(summary.netWalletMinor, 40000); // 300 + 100
  assert.equal(summary.netBankTransferMinor, 40000);
  assert.equal(summary.netVisaMinor, 18000); // 200 - 20

  // Net daily revenue = received sales (1400) + collections (250) - refunds (70) = 1580 EGP (excludes 250 unpaid!)
  assert.equal(summary.netDailyRevenueMinor, 158000);
  assert.equal(summary.unpaidTransferredToCustomerMinor, 25000);
});

test("PDF generators produce valid %PDF buffers in Arabic & English (A4 & Thermal)", async () => {
  const sampleInvoice = {
    invoiceNumber: "SL-2026-0001",
    saleDate: new Date("2026-12-02T10:30:00Z"),
    subtotalMinor: 100000,
    discountMinor: 5000,
    totalMinor: 95000,
    paidMinor: 95000,
    creditAppliedMinor: 0,
    unpaidMinor: 0,
    changeReturnedMinor: 0,
    payments: [
      { paymentMethod: "cash", amountMinor: 50000 },
      { paymentMethod: "visa", amountMinor: 45000, referenceNumber: "VISA-123" },
    ],
    branchId: { name: "Main Branch" },
    cashierId: { name: "Ahmed Cashier" },
    customerId: { name: "Mohamed Ali", customerCode: "412" },
    items: [
      {
        medicineName: "Panadol Extra 24 tabs",
        quantity: 2,
        unitPriceMinor: 50000,
        lineDiscountMinor: 0,
        lineTotalMinor: 100000,
      },
    ],
  };

  const a4En = await buildSalesInvoicePdf({
    invoice: sampleInvoice,
    pharmacyName: "New Life Pharmacy",
    lang: "en",
    format: "a4",
  });
  assert.ok(Buffer.isBuffer(a4En) && a4En.subarray(0, 5).toString() === "%PDF-");

  const thermalAr = await buildSalesInvoicePdf({
    invoice: sampleInvoice,
    pharmacyName: "صيدلية نيو لايف",
    lang: "ar",
    format: "thermal",
  });
  assert.ok(
    Buffer.isBuffer(thermalAr) && thermalAr.subarray(0, 5).toString() === "%PDF-",
  );

  const retPdf = await buildSalesReturnPdf({
    salesReturn: {
      returnNumber: "SR-2026-0001",
      returnDate: new Date("2026-12-02T12:00:00Z"),
      reason: "Customer changed mind",
      totalRefundMinor: 50000,
      refundPayments: [{ paymentMethod: "cash", amountMinor: 50000 }],
      branchId: { name: "Main Branch" },
      salesInvoiceId: { invoiceNumber: "SL-2026-0001" },
      items: [
        {
          medicineName: "Panadol Extra 24 tabs",
          quantity: 1,
          condition: "sellable",
          refundAmountMinor: 50000,
        },
      ],
    },
    pharmacyName: "New Life Pharmacy",
    lang: "ar",
    format: "a4",
  });
  assert.ok(Buffer.isBuffer(retPdf) && retPdf.subarray(0, 5).toString() === "%PDF-");

  const closingPdf = await buildDailyClosingPdf({
    closing: {
      closingNumber: "DC-2026-0001",
      closingDate: new Date("2026-12-02T22:00:00Z"),
      openingCashMinor: 100000,
      cashSalesMinor: 50000,
      walletSalesMinor: 30000,
      bankTransferSalesMinor: 40000,
      visaSalesMinor: 20000,
      totalCollectionsMinor: 15000,
      totalRefundsMinor: 5000,
      cashExpensesMinor: 10000,
      expectedCashMinor: 150000,
      actualCashMinor: 150000,
      differenceMinor: 0,
      netDailyRevenueMinor: 150000,
      unpaidTransferredToCustomerMinor: 20000,
      branchId: { name: "Main Branch" },
      closedBy: { name: "Owner Admin" },
    },
    pharmacyName: "New Life Pharmacy",
    lang: "en",
  });
  assert.ok(
    Buffer.isBuffer(closingPdf) && closingPdf.subarray(0, 5).toString() === "%PDF-",
  );
});
