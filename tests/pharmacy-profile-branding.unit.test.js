import test from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import request from "supertest";
import ExcelJS from "exceljs";
import { createApp } from "../src/app.js";
import {
  readImageDimensions,
  validateLogoImage,
} from "../src/common/utils/imageDimensions.util.js";
import { updatePharmacyProfileSchema } from "../src/schema/settings/settings.schema.js";
import {
  buildPharmacyProfileDto,
  PLATFORM_BRAND_NAME,
} from "../src/modules/settings/branding.service.js";
import {
  buildSalesInvoicePdf,
  buildSalesReturnPdf,
  buildDailyClosingPdf,
} from "../src/modules/sale/invoice.pdf.js";
import { buildSupplierStatementPdf } from "../src/modules/supplier/supplierStatement.pdf.js";
import { buildEmployeeStatementPdf } from "../src/modules/payroll/employeeStatement.pdf.js";
import { buildPurchaseInvoicePdf } from "../src/modules/purchase/purchase.pdf.js";
import { buildPdf } from "../src/modules/report/report.pdf.js";
import { buildExcel } from "../src/modules/report/report.excel.js";
import { ReportKindEnum } from "../src/common/enum/index.js";

// Standard PNG CRC-32 helper so PDFKit and ExcelJS accept generated test PNGs cleanly.
const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
};

const pngChunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
};

/** Generates a genuine minimal valid RGB PNG buffer of given dimensions. */
const makeValidPng = (width, height) => {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowLen = 1 + width * 3;
  const raw = Buffer.alloc(rowLen * height);
  for (let y = 0; y < height; y++) {
    raw[y * rowLen] = 0; // filter none
    for (let x = 0; x < width; x++) {
      const off = y * rowLen + 1 + x * 3;
      raw[off] = 15;
      raw[off + 1] = 118;
      raw[off + 2] = 110;
    }
  }
  const idat = deflateSync(raw);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
};

/** Generates a minimal JPEG header with SOF0 dimensions for dimension parsing tests. */
const makeMinimalJpegHeader = (width, height) =>
  Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, // minimal APP0 (>= 24 bytes total)
    0xff, 0xc0, // SOF0
    0x00, 0x11, // length 17
    0x08, // precision
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xff, 0xd9, // EOI
  ]);

const TEST_PNG_128 = makeValidPng(128, 128);

test("Logo validator: accepts valid 128x128 PNG and reads JPEG dimensions", async () => {
  const pngDims = readImageDimensions(TEST_PNG_128);
  assert.deepEqual(pngDims, { width: 128, height: 128, format: "png" });

  const validated = validateLogoImage({
    buffer: TEST_PNG_128,
    mimeType: "image/png",
    size: TEST_PNG_128.length,
  });
  assert.equal(validated.format, "png");
  assert.equal(validated.width, 128);
  assert.equal(validated.height, 128);

  const jpegDims = readImageDimensions(makeMinimalJpegHeader(320, 180));
  assert.deepEqual(jpegDims, { width: 320, height: 180, format: "jpeg" });
});

test("Logo validator: blocks SVG/XSS payloads, undersized, oversized, and extreme aspect ratio images", () => {
  const svgPayload = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  );
  assert.throws(
    () =>
      validateLogoImage({
        buffer: svgPayload,
        mimeType: "image/svg+xml",
        size: svgPayload.length,
      }),
    (err) => err.cause?.status === 400,
  );
  // Spoofed SVG masquerading as image/png
  assert.throws(
    () =>
      validateLogoImage({
        buffer: svgPayload,
        mimeType: "image/png",
        size: svgPayload.length,
      }),
    (err) => err.cause?.status === 400,
  );

  // Too small (< 64x64)
  const tiny = makeValidPng(32, 32);
  assert.throws(
    () =>
      validateLogoImage({
        buffer: tiny,
        mimeType: "image/png",
        size: tiny.length,
      }),
    (err) => err.cause?.status === 400 && /64x64/.test(err.message),
  );

  // Too large (> 2048x2048) — fake IHDR width/height 2500x2500 with valid PNG signature
  const hugeHeader = Buffer.from(TEST_PNG_128);
  hugeHeader.writeUInt32BE(2500, 16);
  hugeHeader.writeUInt32BE(2500, 20);
  assert.throws(
    () =>
      validateLogoImage({
        buffer: hugeHeader,
        mimeType: "image/png",
        size: hugeHeader.length,
      }),
    (err) => err.cause?.status === 400 && /2048x2048/.test(err.message),
  );

  // Extreme aspect ratio (1200x100 => 12:1 > 6:1)
  const bannerPng = makeValidPng(1200, 100);
  assert.throws(
    () =>
      validateLogoImage({
        buffer: bannerPng,
        mimeType: "image/png",
        size: bannerPng.length,
      }),
    (err) => err.cause?.status === 400 && /6:1/.test(err.message),
  );

  // Exceeds 2 MB size cap
  const oversized = Buffer.alloc(2 * 1024 * 1024 + 10);
  TEST_PNG_128.copy(oversized, 0);
  assert.throws(
    () =>
      validateLogoImage({
        buffer: oversized,
        mimeType: "image/png",
        size: oversized.length,
      }),
    (err) => err.cause?.status === 400 && /2MB/.test(err.message),
  );
});

test("Zod schema: updatePharmacyProfileSchema validates display name, URLs, emails, and optional fields", () => {
  const schema = updatePharmacyProfileSchema(0);
  const headers = { "accept-language": "0" };
  const ok = schema.safeParse({
    headers,
    body: {
      displayName: "صيدلية الشفاء الحديثة",
      commercialName: "Al-Shifa Medical Group",
      primaryPhone: "+201001234567",
      alternativePhone: "+20225551234",
      businessEmail: "care@alshifa-pharmacy.com",
      address: "15 El-Tahrir St, Cairo",
      taxRegistrationNumber: "123-456-789",
      commercialRegistrationNumber: "CR-98765",
      website: "https://alshifa-pharmacy.com",
      socialLinks: {
        facebook: "https://facebook.com/alshifa",
        instagram: "https://instagram.com/alshifa",
        whatsapp: "+201001234567",
      },
      receiptFooter: "نتمنى لكم الشفاء العاجل",
      additionalNotes: "24/7 delivery available",
    },
  });
  assert.equal(ok.success, true);

  const emptyName = schema.safeParse({
    headers,
    body: { displayName: "   " },
  });
  assert.equal(emptyName.success, false);

  const badWebsite = schema.safeParse({
    headers,
    body: {
      displayName: "Al-Shifa Pharmacy",
      website: "javascript:alert(1)",
    },
  });
  assert.equal(badWebsite.success, false);

  const badEmail = schema.safeParse({
    headers,
    body: {
      displayName: "Al-Shifa Pharmacy",
      businessEmail: "not-an-email",
    },
  });
  assert.equal(badEmail.success, false);
});

test("Branding DTO: maps businessName -> displayName, builds cache-busted logoUrl, and layers branch overrides", () => {
  const dto = buildPharmacyProfileDto(
    {
      businessName: "Al-Amal Pharmacy",
      commercialName: "Al-Amal Healthcare LLC",
      businessPhone: "+201000000001",
      businessAddress: "Main HQ, Giza",
      receiptHeader: "Tenant Header",
      receiptFooter: "Tenant Footer",
      currency: "EGP",
      timezone: "Africa/Cairo",
      logoFileId: "507f1f77bcf86cd799439011",
      logoUpdatedAt: new Date("2026-12-01T10:00:00Z"),
    },
    {
      branch: {
        _id: "507f1f77bcf86cd799439022",
        name: "Maadi Branch",
        phone: "+201009999999",
        address: "9 Maadi Corniche",
        receiptHeader: "Maadi Welcome",
        receiptFooter: null,
      },
    },
  );

  assert.equal(dto.displayName, "Al-Amal Pharmacy");
  assert.equal(dto.businessName, "Al-Amal Pharmacy");
  assert.equal(dto.commercialName, "Al-Amal Healthcare LLC");
  assert.equal(dto.primaryPhone, "+201000000001");
  assert.equal(dto.effectivePhone, "+201009999999");
  assert.equal(dto.effectiveAddress, "9 Maadi Corniche");
  assert.equal(dto.effectiveReceiptHeader, "Maadi Welcome");
  assert.equal(dto.effectiveReceiptFooter, "Tenant Footer");
  assert.match(dto.logoUrl, /^\/api\/files\/507f1f77bcf86cd799439011\?v=\d+$/);

  const fallback = buildPharmacyProfileDto(null);
  assert.equal(fallback.displayName, PLATFORM_BRAND_NAME);
  assert.equal(fallback.logoUrl, null);
});

test("HTTP security contract: branding & purchase PDF endpoints reject unauthenticated calls with 401", async () => {
  const app = createApp();
  const endpoints = [
    ["get", "/settings/profile"],
    ["patch", "/settings/profile"],
    ["post", "/settings/profile/logo"],
    ["delete", "/settings/profile/logo"],
    ["get", "/purchases/507f1f77bcf86cd799439011/pdf"],
  ];
  for (const [method, path] of endpoints) {
    const res = await request(app)[method](path);
    assert.equal(
      res.status,
      401,
      `${method.toUpperCase()} ${path} must require authentication`,
    );
  }
});

test("Branded PDFs & Excel exports render cleanly with and without a tenant PNG logo in AR and EN", async () => {
  const brandingWithLogo = {
    displayName: "صيدلية النور الحديثة",
    businessName: "صيدلية النور الحديثة",
    commercialName: "Al-Noor Pharmacy Group",
    primaryPhone: "+201001112222",
    effectivePhone: "+201001112222",
    address: "12 Nasr City, Cairo",
    effectiveAddress: "12 Nasr City, Cairo",
    taxRegistrationNumber: "555-666-777",
    commercialRegistrationNumber: "CR-11223",
    receiptHeader: "أهلاً بكم",
    receiptFooter: "شكراً لزيارتكم",
    effectiveReceiptHeader: "أهلاً بكم",
    effectiveReceiptFooter: "شكراً لزيارتكم",
    currency: "EGP",
    logoBuffer: TEST_PNG_128,
    logoExt: "png",
    branch: { name: "فرع مدينة نصر", phone: "+201001112222" },
  };
  const brandingNoLogo = { ...brandingWithLogo, logoBuffer: null, logoExt: null };

  const sampleSale = {
    invoiceNumber: "INV-2026-0001",
    soldAt: new Date("2026-12-04T12:00:00Z"),
    branch: { name: "فرع مدينة نصر", phone: "+201001112222" },
    cashierName: "Ahmed",
    items: [
      {
        medicineName: "Panadol Extra",
        quantity: 2,
        unitPriceMinor: 5000,
        discountMinor: 0,
        lineTotalMinor: 10000,
      },
    ],
    subtotalMinor: 10000,
    discountMinor: 0,
    totalMinor: 10000,
    amountPaidMinor: 10000,
    changeMinor: 0,
    payments: [{ paymentMethod: "cash", amountMinor: 10000 }],
  };

  const sampleReturn = {
    returnNumber: "RET-2026-0001",
    salesInvoiceNumber: "INV-2026-0001",
    returnedAt: new Date("2026-12-04T13:00:00Z"),
    branch: { name: "فرع مدينة نصر" },
    reason: "Customer exchange",
    items: [
      {
        medicineName: "Panadol Extra",
        quantity: 1,
        condition: "resalable",
        refundAmountMinor: 5000,
      },
    ],
    totalRefundMinor: 5000,
    refundPayments: [{ paymentMethod: "cash", amountMinor: 5000 }],
  };

  const sampleClosing = {
    closingNumber: "DC-2026-0001",
    closedAt: new Date("2026-12-04T22:00:00Z"),
    openingCashMinor: 100000,
    cashSalesMinor: 50000,
    walletSalesMinor: 0,
    bankTransferSalesMinor: 0,
    visaSalesMinor: 0,
    customerCollectionsCashMinor: 0,
    cashRefundsMinor: 5000,
    drawerExpensesMinor: 2000,
    expectedCashMinor: 143000,
    actualCashMinor: 143000,
    differenceMinor: 0,
    differenceStatus: "balanced",
  };

  const samplePurchase = {
    invoiceNumber: "PUR-2026-0001",
    invoiceDate: new Date("2026-12-04T10:00:00Z"),
    status: "approved",
    supplierId: { name: "Egyptian Pharma Dist." },
    branchId: { name: "فرع مدينة نصر", phone: "+201001112222" },
    items: [
      {
        medicineId: { brandName: "Augmentin 1g" },
        batchNumber: "B-101",
        expiryDate: new Date("2028-01-01T00:00:00Z"),
        quantity: 10,
        unitPurchasePriceMinor: 8000,
        lineNetTotalMinor: 80000,
      },
    ],
    totalMinor: 80000,
  };

  const sampleReport = {
    kind: ReportKindEnum.PROFIT,
    businessName: brandingWithLogo.displayName,
    branding: brandingWithLogo,
    currency: "EGP",
    generatedAt: new Date("2026-12-04T15:00:00Z").toISOString(),
    period: { from: "2026-12-01", to: "2026-12-04" },
    summary: {
      cashSalesMinor: 50000,
      cashRefundsMinor: 5000,
      netSalesRevenueMinor: 45000,
      cogsMinor: 30000,
      grossProfitMinor: 15000,
      totalExpensesMinor: 2000,
      netProfitMinor: 13000,
    },
    rows: [],
  };

  const assertPdf = (buf, label) => {
    assert.ok(Buffer.isBuffer(buf), `${label} must return a Buffer`);
    assert.ok(buf.length > 500, `${label} must be non-empty PDF`);
    assert.equal(buf.subarray(0, 5).toString("ascii"), "%PDF-", `${label} must start with %PDF-`);
  };

  for (const branding of [brandingWithLogo, brandingNoLogo]) {
    const tag = branding.logoBuffer ? "with-logo" : "no-logo";
    for (const lang of ["ar", "en"]) {
      assertPdf(
        await buildSalesInvoicePdf(sampleSale, branding, { lang, format: "a4" }),
        `sales-a4-${lang}-${tag}`,
      );
      assertPdf(
        await buildSalesInvoicePdf(sampleSale, branding, { lang, format: "thermal" }),
        `sales-thermal-${lang}-${tag}`,
      );
      assertPdf(
        await buildSalesReturnPdf(sampleReturn, branding, { lang, format: "a4" }),
        `return-a4-${lang}-${tag}`,
      );
      assertPdf(
        await buildDailyClosingPdf(sampleClosing, branding, { lang }),
        `closing-${lang}-${tag}`,
      );
      assertPdf(
        await buildPurchaseInvoicePdf({ purchase: samplePurchase, branding, lang }),
        `purchase-${lang}-${tag}`,
      );
      assertPdf(
        await buildSupplierStatementPdf({
          ledger: {
            supplier: { name: "Egyptian Pharma Dist." },
            summary: {
              totalPurchasesMinor: 80000,
              totalReturnsMinor: 0,
              totalPaymentsMinor: 50000,
              totalCreditsMinor: 0,
              outstandingBalanceMinor: 30000,
            },
            entries: [],
          },
          settings: branding,
          user: { fullName: "Owner" },
          lang,
        }),
        `supplier-${lang}-${tag}`,
      );
      assertPdf(
        await buildEmployeeStatementPdf({
          statement: {
            employee: { fullName: "Dr. Sara" },
            summary: {
              currentBaseSalaryMinor: 600000,
              totalBonusesMinor: 50000,
              totalDeductionsMinor: 0,
              totalAdvancesMinor: 100000,
              outstandingAdvancesMinor: 100000,
              totalPaidSalaryMinor: 550000,
              remainingCurrentMonthMinor: 0,
            },
            records: [],
          },
          settings: branding,
          user: { fullName: "Owner" },
          lang,
        }),
        `employee-${lang}-${tag}`,
      );
      assertPdf(
        await buildPdf({ ...sampleReport, branding }, lang),
        `report-pdf-${lang}-${tag}`,
      );
    }
  }

  // Verify Excel export embeds tenant displayName and logo image
  const xlsxBuf = await buildExcel(sampleReport, "en");
  assert.ok(Buffer.isBuffer(xlsxBuf) && xlsxBuf.length > 1000);
  const loaded = new ExcelJS.Workbook();
  await loaded.xlsx.load(xlsxBuf);
  const summarySheet = loaded.worksheets[0];
  assert.ok(summarySheet, "Excel workbook must have a summary sheet");
  assert.ok(
    String(summarySheet.getCell("A1").value).includes("صيدلية النور الحديثة"),
    "Summary sheet A1 must contain custom pharmacy displayName",
  );
  assert.ok(
    summarySheet.getImages().length >= 1,
    "Summary sheet must contain embedded pharmacy logo image",
  );
});
