import {
  createBilingualPdf,
  formatPdfDate,
  PDF_BORDER,
  PDF_DARK,
  PDF_GRAY,
  PDF_PRIMARY,
  PDF_STRIPE,
} from "../../common/pdf/pdf.util.js";
import { formatMinor } from "../accounting/money.js";

export const buildEmployeeStatementPdf = async ({
  statement,
  settings,
  user,
  lang = "ar",
  from = null,
  to = null,
}) => {
  const rtl = lang === "ar";
  const pharmacyName = settings?.businessName || "Newlife Pharmacy";
  const empName = statement.employee?.fullName || "Employee";
  const title = rtl
    ? `كشف حساب موظف — ${empName}`
    : `Employee Financial Statement — ${empName}`;

  const { doc, align, L, W, fit, drawText, toBuffer } = createBilingualPdf({
    title,
    author: pharmacyName,
    lang,
    layout: "portrait",
  });

  const cur = rtl ? "ج.م" : "EGP";
  const money = (m) => `${formatMinor(m ?? 0)} ${cur}`;

  doc.rect(L, 32, W, 56).fill(PDF_PRIMARY);
  doc.fillColor("#FFFFFF").font("B").fontSize(15);
  drawText(title, L + 12, 42, { width: W - 24, align });
  doc.font("R").fontSize(9.5);
  drawText(
    rtl
      ? `${pharmacyName}  |  الفترة: ${from || "البداية"} إلى ${to || formatPdfDate(new Date())}  |  بواسطة: ${user?.fullName || "المالك"}`
      : `${pharmacyName}  |  Period: ${from || "Beginning"} to ${to || formatPdfDate(new Date())}  |  By: ${user?.fullName || "Owner"}`,
    L + 12,
    66,
    { width: W - 24, align },
  );

  let y = 104;
  const kpis = [
    {
      label: rtl ? "الراتب الأساسي" : "Base Salary",
      value: money(statement.summary.currentBaseSalaryMinor),
    },
    {
      label: rtl ? "المكافآت المعتمدة" : "Approved Bonuses",
      value: money(statement.summary.approvedBonusesMinor),
    },
    {
      label: rtl ? "الخصومات المعتمدة" : "Approved Deductions",
      value: money(statement.summary.approvedSalaryOffsetDeductionsMinor),
    },
    {
      label: rtl ? "إجمالي المدفوع نقداً" : "Total Cash Paid",
      value: money(statement.summary.totalCashPaidMinor),
    },
    {
      label: rtl ? "مستحقات غير مدفوعة" : "Unpaid Approved Net",
      value: money(statement.summary.outstandingApprovedNetMinor),
    },
  ];

  const cardW = (W - 24) / 5;
  kpis.forEach((k, idx) => {
    const cx = rtl ? L + W - (idx + 1) * cardW - idx * 6 : L + idx * (cardW + 6);
    doc.rect(cx, y, cardW, 42).fillAndStroke(PDF_STRIPE, PDF_BORDER);
    doc.fillColor(PDF_GRAY).font("R").fontSize(8);
    drawText(fit(k.label, cardW - 8), cx + 4, y + 6, {
      width: cardW - 8,
      align: "center",
    });
    doc.fillColor(PDF_DARK).font("B").fontSize(9.5);
    drawText(fit(k.value, cardW - 8), cx + 4, y + 22, {
      width: cardW - 8,
      align: "center",
    });
  });

  y += 58;

  // Section 1: Adjustments
  doc.fillColor(PDF_DARK).font("B").fontSize(11);
  drawText(
    rtl ? "المكافآت والخصومات" : "Bonuses & Deductions",
    L,
    y,
    { width: W, align },
  );
  y += 18;

  const adjCols = [
    { key: "date", label: rtl ? "التاريخ" : "Date", w: 72 },
    { key: "type", label: rtl ? "النوع" : "Type", w: 70 },
    { key: "status", label: rtl ? "الحالة" : "Status", w: 80 },
    { key: "amount", label: rtl ? "المبلغ" : "Amount", w: 80 },
    { key: "reason", label: rtl ? "السبب" : "Reason", w: W - 302 },
  ];
  const oAdjCols = rtl ? [...adjCols].reverse() : adjCols;

  doc.rect(L, y, W, 20).fill(PDF_DARK);
  doc.fillColor("#FFFFFF").font("B").fontSize(8.5);
  let cx = L;
  for (const c of oAdjCols) {
    drawText(fit(c.label, c.w - 6), cx + 3, y + 5, {
      width: c.w - 6,
      align: "center",
    });
    cx += c.w;
  }
  y += 20;

  for (const [idx, a] of (statement.adjustments ?? []).entries()) {
    if (y > doc.page.height - 60) {
      doc.addPage();
      y = 40;
    }
    if (idx % 2 === 1) doc.rect(L, y, W, 19).fill(PDF_STRIPE);
    doc.strokeColor(PDF_BORDER).moveTo(L, y + 19).lineTo(L + W, y + 19).stroke();
    doc.fillColor(PDF_DARK).font("R").fontSize(8);
    const vals = {
      date: formatPdfDate(a.effectiveDate || a.createdAt),
      type:
        a.type === "bonus"
          ? rtl
            ? "مكافأة"
            : "Bonus"
          : rtl
            ? "خصم"
            : "Deduction",
      status: a.status,
      amount: formatMinor(a.amountMinor),
      reason: a.reason || "—",
    };
    let rx = L;
    for (const c of oAdjCols) {
      drawText(fit(vals[c.key], c.w - 6), rx + 3, y + 5, {
        width: c.w - 6,
        align: c.key === "reason" ? align : "center",
      });
      rx += c.w;
    }
    y += 19;
  }

  y += 16;
  if (y > doc.page.height - 100) {
    doc.addPage();
    y = 40;
  }

  // Section 2: Payroll Payments
  doc.fillColor(PDF_DARK).font("B").fontSize(11);
  drawText(
    rtl ? "دفعات الرواتب المصروفة" : "Payroll Payouts",
    L,
    y,
    { width: W, align },
  );
  y += 18;

  const payCols = [
    { key: "date", label: rtl ? "التاريخ" : "Date", w: 72 },
    { key: "num", label: rtl ? "رقم السند" : "Voucher #", w: 78 },
    { key: "base", label: rtl ? "الأساسي" : "Base", w: 76 },
    { key: "bonus", label: rtl ? "مكافآت" : "Bonuses", w: 76 },
    { key: "ded", label: rtl ? "خصومات" : "Deductions", w: 76 },
    { key: "net", label: rtl ? "الصافي المدفوع" : "Net Paid", w: W - 378 },
  ];
  const oPayCols = rtl ? [...payCols].reverse() : payCols;

  doc.rect(L, y, W, 20).fill(PDF_DARK);
  doc.fillColor("#FFFFFF").font("B").fontSize(8.5);
  cx = L;
  for (const c of oPayCols) {
    drawText(fit(c.label, c.w - 6), cx + 3, y + 5, {
      width: c.w - 6,
      align: "center",
    });
    cx += c.w;
  }
  y += 20;

  for (const [idx, p] of (statement.payments ?? []).entries()) {
    if (y > doc.page.height - 60) {
      doc.addPage();
      y = 40;
    }
    if (idx % 2 === 1) doc.rect(L, y, W, 19).fill(PDF_STRIPE);
    doc.strokeColor(PDF_BORDER).moveTo(L, y + 19).lineTo(L + W, y + 19).stroke();
    doc.fillColor(PDF_DARK).font("R").fontSize(8);
    const vals = {
      date: formatPdfDate(p.paidAt),
      num: p.paymentNumber || "—",
      base: formatMinor(p.baseSalaryComponentMinor ?? 0),
      bonus: formatMinor(p.bonusesComponentMinor ?? 0),
      ded: formatMinor(p.deductionsOffsetMinor ?? 0),
      net: formatMinor(p.netPaidMinor ?? 0),
    };
    let rx = L;
    for (const c of oPayCols) {
      drawText(fit(vals[c.key], c.w - 6), rx + 3, y + 5, {
        width: c.w - 6,
        align: "center",
      });
      rx += c.w;
    }
    y += 19;
  }

  return toBuffer();
};
