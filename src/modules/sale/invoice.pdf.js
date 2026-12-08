import PDFDocument from "pdfkit";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hasArabic, money, visualRuns } from "../report/report.format.js";

const FONT_DIR = resolve(
  fileURLToPath(new URL("../../../assets/fonts", import.meta.url)),
);
const PRIMARY = "#0F766E";
const DARK = "#0F172A";
const MUTED = "#64748B";
const BORDER = "#CBD5E1";

const LABELS = {
  ar: {
    salesInvoice: "فاتورة مبيعات",
    returnInvoice: "فاتورة مرتجع مبيعات",
    dailyClosing: "تقرير الإقفال اليومي ومطابقة الخزينة",
    invoiceNo: "رقم الفاتورة",
    returnNo: "رقم المرتجع",
    origInvoice: "الفاتورة الأصلية",
    closingNo: "رقم الإقفال",
    date: "التاريخ",
    branch: "الفرع",
    cashier: "الكاشير",
    customer: "العميل",
    item: "الصنف",
    qty: "الكمية",
    price: "السعر",
    discount: "الخصم",
    total: "الإجمالي",
    subtotal: "الإجمالي الفرعي",
    invoiceDiscount: "خصم الفاتورة",
    finalTotal: "الصافي النهائي",
    payments: "طرق الدفع",
    paid: "المدفوع",
    creditApplied: "رصيد مستخدم",
    unpaid: "المتبقي على الحساب",
    change: "الباقي",
    refundTotal: "إجمالي الاسترداد",
    reason: "السبب",
    condition: "الحالة",
    cash: "نقدي",
    wallet: "محفظة",
    bank_transfer: "تحويل بنكي",
    visa: "فيزا",
    mixed: "مختلط",
    credit: "رصيد عميل",
    unpaidMethod: "آجل (حساب عميل)",
    openingCash: "الرصيد الافتتاحي",
    cashSales: "مبيعات نقدي",
    walletSales: "مبيعات محفظة",
    bankSales: "مبيعات تحويل بنكي",
    visaSales: "مبيعات فيزا",
    collections: "تحصيلات عملاء",
    refunds: "المرتجعات",
    expenses: "مصروفات الدرج",
    expectedCash: "النقدي المتوقع بالدرج",
    actualCash: "النقدي الفعلي المعدود",
    difference: "الفرق",
    netRevenue: "صافي الإيراد المحصّل",
    unpaidReceivables: "آجل محوّل لحسابات العملاء",
    closedBy: "أُغلق بواسطة",
    packUnit: "علبة",
    stripUnit: "شريط",
    individual: "فرد",
    institution: "مؤسسة",
    soldWithoutStock: "مباع بدون رصيد",
    shortageUnits: "بدون رصيد",
  },
  en: {
    salesInvoice: "Sales Invoice",
    returnInvoice: "Sales Return Invoice",
    dailyClosing: "Daily Closing & Cash Reconciliation",
    invoiceNo: "Invoice #",
    returnNo: "Return #",
    origInvoice: "Original Invoice",
    closingNo: "Closing #",
    date: "Date",
    branch: "Branch",
    cashier: "Cashier",
    customer: "Customer",
    item: "Medicine",
    qty: "Qty",
    price: "Price",
    discount: "Disc.",
    total: "Total",
    subtotal: "Subtotal",
    invoiceDiscount: "Invoice Discount",
    finalTotal: "Final Total",
    payments: "Payment Methods",
    paid: "Paid",
    creditApplied: "Credit Applied",
    unpaid: "Remaining Balance",
    change: "Change",
    refundTotal: "Total Refund",
    reason: "Reason",
    condition: "Condition",
    cash: "Cash",
    wallet: "Wallet",
    bank_transfer: "Bank Transfer",
    visa: "Visa",
    mixed: "Mixed",
    credit: "Customer Credit",
    unpaidMethod: "Unpaid (On Account)",
    openingCash: "Opening Cash",
    cashSales: "Cash Sales",
    walletSales: "Wallet Sales",
    bankSales: "Bank Transfer Sales",
    visaSales: "Visa Sales",
    collections: "Customer Collections",
    refunds: "Refunds",
    expenses: "Drawer Expenses",
    expectedCash: "Expected Drawer Cash",
    actualCash: "Actual Counted Cash",
    difference: "Difference",
    netRevenue: "Net Collected Revenue",
    unpaidReceivables: "Unpaid Transferred to Accounts",
    closedBy: "Closed By",
    packUnit: "pack",
    stripUnit: "strip",
    individual: "Individual",
    institution: "Institution",
    soldWithoutStock: "Sold without stock",
    shortageUnits: "without stock",
  },
};

const createPdfHelper = ({ size, margin, lang = "ar", title }) => {
  const rtl = lang === "ar";
  const doc = new PDFDocument({
    size,
    margin,
    bufferPages: true,
    info: { Title: title },
  });
  const chunks = [];
  const done = new Promise((resolvePdf, reject) => {
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolvePdf(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  doc.registerFont("R", resolve(FONT_DIR, "NotoNaskhArabic-Regular.ttf"));
  doc.registerFont("B", resolve(FONT_DIR, "NotoNaskhArabic-Bold.ttf"));

  const L = doc.page.margins.left;
  const W = doc.page.width - L - doc.page.margins.right;
  const align = rtl ? "right" : "left";
  const Lbl = LABELS[lang] ?? LABELS.en;

  const drawText = (s, x, y, o = {}) => {
    const str = String(s ?? "");
    if (!hasArabic(str)) {
      return doc.text(str, x, y, { lineBreak: false, ...o });
    }
    const space = doc.widthOfString(" ");
    const pieces = [];
    for (const run of visualRuns(str)) {
      if (!run.rtl) {
        pieces.push({ t: run.text });
        continue;
      }
      const parts = run.text
        .split(/(\s+)/)
        .filter((p) => p !== "")
        .reverse();
      parts.forEach((p) =>
        /^\s+$/.test(p)
          ? pieces.push({ gap: space * p.length })
          : pieces.push({ t: p }),
      );
    }
    const wOf = (p) => (p.gap !== undefined ? p.gap : doc.widthOfString(p.t));
    const total = pieces.reduce((a, p) => a + wOf(p), 0);
    const w = o.width ?? total;
    let cx =
      o.align === "right"
        ? x + w - total
        : o.align === "center"
          ? x + (w - total) / 2
          : x;
    pieces.forEach((p) => {
      if (p.t !== undefined) doc.text(p.t, cx, y, { lineBreak: false });
      cx += wOf(p);
    });
    return doc;
  };

  const drawPair = (label, value, y, { bold = false, fontSize = 9, color = DARK } = {}) => {
    doc.font(bold ? "B" : "R").fontSize(fontSize).fillColor(color);
    if (rtl) {
      drawText(label, L + W * 0.45, y, { width: W * 0.55, align: "right" });
      drawText(value, L, y, { width: W * 0.45, align: "left" });
    } else {
      drawText(label, L, y, { width: W * 0.55, align: "left" });
      drawText(value, L + W * 0.55, y, { width: W * 0.45, align: "right" });
    }
  };

  const drawRule = (y) => {
    doc
      .save()
      .strokeColor(BORDER)
      .lineWidth(0.75)
      .moveTo(L, y)
      .lineTo(L + W, y)
      .stroke()
      .restore();
  };

  return { doc, done, L, W, rtl, align, Lbl, drawText, drawPair, drawRule };
};

const methodLabel = (Lbl, m) => Lbl[m] ?? (m === "unpaid" ? Lbl.unpaidMethod : m);

/**
 * Generates bilingual RTL/LTR historical Sales Invoice PDF (A4 or 80mm thermal).
 * Always uses historical invoice prices & discounts — never recalculates from current catalog.
 */
export const buildSalesInvoicePdf = (
  sale,
  settings = {},
  { lang = "ar", format = "a4" } = {},
) => {
  const isThermal = format === "thermal";
  const itemCount = sale.items?.length ?? 0;
  const pageSize = isThermal
    ? [226, Math.max(420, 310 + itemCount * 24)]
    : "A4";
  const margin = isThermal ? 12 : 36;
  const businessName =
    settings.displayName || settings.businessName || "New Life Pharmacy";
  const currency = settings.currency || "EGP";
  const effectivePhone =
    sale.branch?.phone || settings.effectivePhone || settings.businessPhone || null;
  const effectiveAddress =
    sale.branch?.address ||
    settings.effectiveAddress ||
    settings.businessAddress ||
    null;
  const effectiveHeader =
    sale.branch?.receiptHeader ||
    settings.effectiveReceiptHeader ||
    settings.receiptHeader ||
    null;
  const effectiveFooter =
    sale.branch?.receiptFooter ||
    settings.effectiveReceiptFooter ||
    settings.receiptFooter ||
    null;

  const { doc, done, L, W, rtl, align, Lbl, drawText, drawPair, drawRule } =
    createPdfHelper({
      size: pageSize,
      margin,
      lang,
      title: `${businessName} - ${sale.invoiceNumber}`,
    });

  let y = margin;
  const hasLogo =
    Buffer.isBuffer(settings.logoBuffer) && settings.logoBuffer.length > 0;
  if (hasLogo) {
    try {
      if (isThermal) {
        const logoBox = 34;
        doc.image(settings.logoBuffer, L + (W - logoBox) / 2, y, {
          fit: [logoBox, logoBox],
          align: "center",
          valign: "center",
        });
        y += logoBox + 4;
      } else {
        const logoBox = 42;
        const logoX = rtl ? L : L + W - logoBox;
        doc.image(settings.logoBuffer, logoX, y, {
          fit: [logoBox, logoBox],
          align: "center",
          valign: "center",
        });
      }
    } catch {
      // Fallback cleanly to text header
    }
  }

  const headerW = !isThermal && hasLogo ? W - 52 : W;
  const headerX = !isThermal && hasLogo && rtl ? L + 52 : L;

  if (effectiveHeader && effectiveHeader !== businessName) {
    doc.font("R").fontSize(isThermal ? 7 : 8.5).fillColor(MUTED);
    drawText(effectiveHeader, headerX, y, {
      width: headerW,
      align: isThermal ? "center" : align,
    });
    y += isThermal ? 10 : 12;
  }

  doc.font("B").fontSize(isThermal ? 11 : 16).fillColor(PRIMARY);
  drawText(businessName, headerX, y, {
    width: headerW,
    align: isThermal ? "center" : align,
  });
  y += isThermal ? 15 : 21;

  if (settings.commercialName && settings.commercialName !== businessName) {
    doc.font("R").fontSize(isThermal ? 7 : 9).fillColor(MUTED);
    drawText(settings.commercialName, headerX, y, {
      width: headerW,
      align: isThermal ? "center" : align,
    });
    y += isThermal ? 10 : 13;
  }

  const contactInfo = [effectivePhone, effectiveAddress].filter(Boolean).join(" · ");
  if (contactInfo) {
    doc.font("R").fontSize(isThermal ? 6.5 : 8.5).fillColor(MUTED);
    drawText(contactInfo, headerX, y, {
      width: headerW,
      align: isThermal ? "center" : align,
    });
    y += isThermal ? 10 : 13;
  }

  const regInfo = [
    settings.taxRegistrationNumber
      ? `${rtl ? "الرقم الضريبي" : "TRN"}: ${settings.taxRegistrationNumber}`
      : null,
    settings.commercialRegistrationNumber
      ? `${rtl ? "السجل التجاري" : "CR"}: ${settings.commercialRegistrationNumber}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  if (regInfo && !isThermal) {
    doc.font("R").fontSize(8).fillColor(MUTED);
    drawText(regInfo, headerX, y, { width: headerW, align });
    y += 12;
  }

  doc.font("B").fontSize(isThermal ? 9 : 12).fillColor(DARK);
  drawText(Lbl.salesInvoice, headerX, y, {
    width: headerW,
    align: isThermal ? "center" : align,
  });
  y = Math.max(y + (isThermal ? 14 : 20), !isThermal && hasLogo ? margin + 48 : 0);

  drawRule(y);
  y += 8;

  const fs = isThermal ? 7.5 : 9.5;
  const step = isThermal ? 12 : 16;

  drawPair(Lbl.invoiceNo, sale.invoiceNumber, y, { bold: true, fontSize: fs });
  y += step;
  drawPair(
    Lbl.date,
    new Date(sale.soldAt || Date.now()).toISOString().slice(0, 16).replace("T", " "),
    y,
    { fontSize: fs, color: MUTED },
  );
  y += step;
  if (sale.branch?.name) {
    drawPair(Lbl.branch, sale.branch.name, y, { fontSize: fs });
    y += step;
  }
  if (sale.cashier?.fullName) {
    drawPair(Lbl.cashier, sale.cashier.fullName, y, { fontSize: fs });
    y += step;
  }
  if (sale.customer?.name || sale.customer?.phone) {
    const custTypeLabel = sale.customer.customerType
      ? Lbl[sale.customer.customerType]
      : null;
    drawPair(
      Lbl.customer,
      [sale.customer.name, custTypeLabel, sale.customer.phone]
        .filter(Boolean)
        .join(" · "),
      y,
      { fontSize: fs },
    );
    y += step;
  }

  y += 4;
  drawRule(y);
  y += 8;

  // Items
  for (const it of sale.items ?? []) {
    const unitPrice =
      it.saleUnitPriceMinor ?? it.unitSellingPriceMinor ?? it.unitPriceMinor ?? 0;
    const hasStripMeta = (it.stripsPerPackSnapshot ?? 1) >= 2 && it.saleUnit;
    const displayQty = hasStripMeta ? (it.saleQuantity ?? it.quantity) : it.quantity;
    const unitSuffix = hasStripMeta
      ? ` ${it.saleUnit === "strip" ? Lbl.stripUnit : Lbl.packUnit}`
      : "";
    const label = `${it.medicineName} (x${displayQty}${unitSuffix})`;
    const val = `${money(it.lineTotalMinor)} ${currency}`;
    drawPair(label, val, y, { fontSize: fs });
    y += step;
    if (it.soldWithoutStock && (it.shortageQuantity ?? 0) > 0) {
      drawPair(
        `  [${Lbl.soldWithoutStock}: ${it.shortageQuantity}/${it.quantity}]`,
        "",
        y,
        { fontSize: isThermal ? 6.5 : 8, color: MUTED },
      );
      y += isThermal ? 10 : 12;
    }
    if (!isThermal && (it.discountMinor ?? 0) > 0) {
      drawPair(
        `  ${Lbl.price}: ${money(unitPrice)} | ${Lbl.discount}: -${money(it.discountMinor)}`,
        "",
        y,
        { fontSize: 8, color: MUTED },
      );
      y += 12;
    }
  }

  y += 4;
  drawRule(y);
  y += 8;

  drawPair(Lbl.subtotal, `${money(sale.subtotalMinor)} ${currency}`, y, { fontSize: fs });
  y += step;
  if ((sale.discountMinor ?? 0) > 0) {
    drawPair(Lbl.invoiceDiscount, `-${money(sale.discountMinor)} ${currency}`, y, {
      fontSize: fs,
      color: MUTED,
    });
    y += step;
  }
  drawPair(Lbl.finalTotal, `${money(sale.totalMinor)} ${currency}`, y, {
    bold: true,
    fontSize: isThermal ? 9 : 11,
    color: PRIMARY,
  });
  y += step + 4;

  // Payments breakdown
  const payList =
    sale.payments && sale.payments.length > 0
      ? sale.payments
      : [{ paymentMethod: sale.paymentMethod || "cash", amountMinor: sale.paidMinor ?? sale.totalMinor }];

  doc.font("B").fontSize(fs).fillColor(MUTED);
  drawText(Lbl.payments, L, y, { width: W, align });
  y += step;

  for (const p of payList) {
    drawPair(
      methodLabel(Lbl, p.paymentMethod),
      `${money(p.amountMinor)} ${currency}`,
      y,
      { fontSize: fs },
    );
    y += step;
  }
  if ((sale.creditAppliedMinor ?? 0) > 0) {
    drawPair(Lbl.creditApplied, `${money(sale.creditAppliedMinor)} ${currency}`, y, {
      fontSize: fs,
    });
    y += step;
  }
  if ((sale.unpaidMinor ?? 0) > 0) {
    drawPair(Lbl.unpaid, `${money(sale.unpaidMinor)} ${currency}`, y, {
      bold: true,
      fontSize: fs,
    });
    y += step;
  }
  if ((sale.changeReturnedMinor ?? 0) > 0) {
    drawPair(Lbl.change, `${money(sale.changeReturnedMinor)} ${currency}`, y, {
      fontSize: fs,
    });
    y += step;
  }

  if (effectiveFooter) {
    y += 8;
    drawRule(y);
    y += 8;
    doc.font("R").fontSize(isThermal ? 7 : 8.5).fillColor(MUTED);
    drawText(effectiveFooter, L, y, { width: W, align: "center" });
  }

  doc.end();
  return done;
};

/** Generates bilingual RTL/LTR Sales Return Invoice PDF */
export const buildSalesReturnPdf = (
  ret,
  settings = {},
  { lang = "ar", format = "a4" } = {},
) => {
  const isThermal = format === "thermal";
  const pageSize = isThermal ? [226, 460] : "A4";
  const margin = isThermal ? 12 : 36;
  const businessName =
    settings.displayName || settings.businessName || "New Life Pharmacy";
  const currency = settings.currency || "EGP";
  const effectivePhone =
    ret.branch?.phone || settings.effectivePhone || settings.businessPhone || null;

  const { doc, done, L, W, rtl, align, Lbl, drawText, drawPair, drawRule } =
    createPdfHelper({
      size: pageSize,
      margin,
      lang,
      title: `${businessName} - ${ret.returnNumber}`,
    });

  let y = margin;
  const hasLogo =
    Buffer.isBuffer(settings.logoBuffer) && settings.logoBuffer.length > 0;
  if (hasLogo) {
    try {
      if (isThermal) {
        doc.image(settings.logoBuffer, L + (W - 32) / 2, y, {
          fit: [32, 32],
          align: "center",
          valign: "center",
        });
        y += 36;
      } else {
        const logoX = rtl ? L : L + W - 40;
        doc.image(settings.logoBuffer, logoX, y, {
          fit: [40, 40],
          align: "center",
          valign: "center",
        });
      }
    } catch {
      /* ignore invalid logo */
    }
  }
  const headerW = !isThermal && hasLogo ? W - 48 : W;
  const headerX = !isThermal && hasLogo && rtl ? L + 48 : L;

  doc.font("B").fontSize(isThermal ? 11 : 16).fillColor(PRIMARY);
  drawText(businessName, headerX, y, {
    width: headerW,
    align: isThermal ? "center" : align,
  });
  y += isThermal ? 15 : 21;

  if (effectivePhone) {
    doc.font("R").fontSize(isThermal ? 6.5 : 8.5).fillColor(MUTED);
    drawText(effectivePhone, headerX, y, {
      width: headerW,
      align: isThermal ? "center" : align,
    });
    y += isThermal ? 10 : 13;
  }

  doc.font("B").fontSize(isThermal ? 9 : 12).fillColor(DARK);
  drawText(Lbl.returnInvoice, headerX, y, {
    width: headerW,
    align: isThermal ? "center" : align,
  });
  y = Math.max(y + (isThermal ? 14 : 20), !isThermal && hasLogo ? margin + 44 : 0);

  drawRule(y);
  y += 8;

  const fs = isThermal ? 7.5 : 9.5;
  const step = isThermal ? 12 : 16;

  drawPair(Lbl.returnNo, ret.returnNumber || String(ret._id), y, { bold: true, fontSize: fs });
  y += step;
  if (ret.salesInvoiceNumber) {
    drawPair(Lbl.origInvoice, ret.salesInvoiceNumber, y, { fontSize: fs });
    y += step;
  }
  drawPair(
    Lbl.date,
    new Date(ret.returnedAt || Date.now()).toISOString().slice(0, 16).replace("T", " "),
    y,
    { fontSize: fs, color: MUTED },
  );
  y += step;
  if (ret.branch?.name) {
    drawPair(Lbl.branch, ret.branch.name, y, { fontSize: fs });
    y += step;
  }
  if (ret.reason) {
    drawPair(Lbl.reason, ret.reason, y, { fontSize: fs, color: MUTED });
    y += step;
  }

  y += 4;
  drawRule(y);
  y += 8;

  for (const it of ret.items ?? []) {
    drawPair(
      `${it.medicineName || "Item"} (x${it.quantity} · ${it.condition})`,
      `${money(it.refundAmountMinor ?? it.refundMinor ?? 0)} ${currency}`,
      y,
      { fontSize: fs },
    );
    y += step;
  }

  y += 4;
  drawRule(y);
  y += 8;

  drawPair(Lbl.refundTotal, `${money(ret.totalRefundMinor)} ${currency}`, y, {
    bold: true,
    fontSize: isThermal ? 9 : 11,
    color: PRIMARY,
  });
  y += step + 2;

  const refundList =
    ret.refundPayments && ret.refundPayments.length > 0
      ? ret.refundPayments
      : [{ paymentMethod: ret.paymentMethod || "cash", amountMinor: ret.totalRefundMinor }];

  for (const p of refundList) {
    drawPair(
      methodLabel(Lbl, p.paymentMethod),
      `${money(p.amountMinor)} ${currency}`,
      y,
      { fontSize: fs },
    );
    y += step;
  }

  doc.end();
  return done;
};

/** Generates bilingual RTL/LTR Daily Closing & Cash Drawer Reconciliation PDF */
export const buildDailyClosingPdf = (closing, settings = {}, lang = "ar") => {
  const businessName =
    settings.displayName || settings.businessName || "New Life Pharmacy";
  const currency = settings.currency || "EGP";
  const { doc, done, L, W, rtl, align, Lbl, drawText, drawPair, drawRule } =
    createPdfHelper({
      size: "A4",
      margin: 36,
      lang,
      title: `${businessName} - ${closing.closingNumber}`,
    });

  let y = 36;
  const hasLogo =
    Buffer.isBuffer(settings.logoBuffer) && settings.logoBuffer.length > 0;
  if (hasLogo) {
    try {
      const logoX = rtl ? L : L + W - 40;
      doc.image(settings.logoBuffer, logoX, y, {
        fit: [40, 40],
        align: "center",
        valign: "center",
      });
    } catch {
      /* fallback cleanly */
    }
  }
  const headerW = hasLogo ? W - 48 : W;
  const headerX = hasLogo && rtl ? L + 48 : L;

  doc.font("B").fontSize(16).fillColor(PRIMARY);
  drawText(businessName, headerX, y, { width: headerW, align });
  y += 22;
  doc.font("B").fontSize(12).fillColor(DARK);
  drawText(Lbl.dailyClosing, headerX, y, { width: headerW, align });
  y = Math.max(y + 20, hasLogo ? 82 : 0);
  drawRule(y);
  y += 10;

  const rows = [
    [Lbl.closingNo, closing.closingNumber, true],
    [Lbl.date, closing.businessDate, false],
    [Lbl.branch, closing.branchId?.name || "—", false],
    [Lbl.closedBy, closing.closedBy?.fullName || "—", false],
    ["---", "", false],
    [Lbl.cashSales, `${money(closing.cashSalesMinor)} ${currency}`, false],
    [Lbl.walletSales, `${money(closing.walletSalesMinor)} ${currency}`, false],
    [Lbl.bankSales, `${money(closing.bankTransferSalesMinor)} ${currency}`, false],
    [Lbl.visaSales, `${money(closing.visaSalesMinor)} ${currency}`, false],
    [Lbl.collections, `${money(closing.totalCollectionsMinor)} ${currency}`, false],
    [Lbl.refunds, `-${money(closing.totalRefundsMinor)} ${currency}`, false],
    [Lbl.netRevenue, `${money(closing.netDailyRevenueMinor)} ${currency}`, true],
    [
      Lbl.unpaidReceivables,
      `${money(closing.unpaidTransferredToCustomerMinor)} ${currency}`,
      false,
    ],
    ["---", "", false],
    [Lbl.openingCash, `${money(closing.openingCashMinor)} ${currency}`, false],
    [Lbl.expenses, `-${money(closing.cashExpensesMinor)} ${currency}`, false],
    [Lbl.expectedCash, `${money(closing.expectedCashMinor)} ${currency}`, true],
    [Lbl.actualCash, `${money(closing.actualCashMinor)} ${currency}`, true],
    [
      Lbl.difference,
      `${closing.differenceMinor >= 0 ? "+" : "-"}${money(Math.abs(closing.differenceMinor))} ${currency} (${closing.discrepancyStatus})`,
      true,
    ],
  ];

  for (const [label, value, bold] of rows) {
    if (label === "---") {
      y += 4;
      drawRule(y);
      y += 10;
      continue;
    }
    drawPair(label, value, y, { bold, fontSize: bold ? 10 : 9.5 });
    y += 18;
  }

  doc.end();
  return done;
};
