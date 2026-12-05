import {
  createBilingualPdf,
  drawBrandedPdfHeader,
  formatPdfDate,
  PDF_BORDER,
  PDF_DARK,
  PDF_GRAY,
  PDF_STRIPE,
} from "../../common/pdf/pdf.util.js";
import { formatMinor } from "../accounting/money.js";

/** Generates a branded bilingual RTL/LTR Purchase Invoice PDF. */
export const buildPurchaseInvoicePdf = async ({
  purchase,
  branding = {},
  lang = "ar",
}) => {
  const rtl = lang === "ar";
  const displayName =
    branding?.displayName || branding?.businessName || "New Life Pharmacy";
  const cur = branding?.currency || "EGP";
  const title = rtl
    ? `فاتورة مشتريات — ${purchase.invoiceNumber}`
    : `Purchase Invoice — ${purchase.invoiceNumber}`;

  const { doc, align, L, W, fit, drawText, toBuffer } = createBilingualPdf({
    title: `${displayName} — ${title}`,
    author: displayName,
    lang,
    layout: "portrait",
  });

  const subtitle = rtl
    ? `المورد: ${purchase.supplierId?.name || "—"}  |  التاريخ: ${formatPdfDate(purchase.invoiceDate)}  |  الحالة: ${purchase.status}`
    : `Supplier: ${purchase.supplierId?.name || "—"}  |  Date: ${formatPdfDate(purchase.invoiceDate)}  |  Status: ${purchase.status}`;

  let y = drawBrandedPdfHeader({
    doc,
    branding: {
      ...branding,
      displayName,
      branch:
        purchase.branchId && typeof purchase.branchId === "object"
          ? purchase.branchId
          : branding.branch,
    },
    title,
    subtitle,
    rtl,
    L,
    W,
    y: 32,
    fit,
    drawText,
  });

  const cols = [
    { key: "med", label: rtl ? "الدواء" : "Medicine", w: 180 },
    { key: "batch", label: rtl ? "التشغيلة" : "Batch", w: 72 },
    { key: "exp", label: rtl ? "الصلاحية" : "Expiry", w: 68 },
    { key: "qty", label: rtl ? "الكمية" : "Qty", w: 50 },
    { key: "unit", label: rtl ? "سعر الوحدة" : "Unit Price", w: 72 },
    { key: "total", label: rtl ? "الإجمالي" : "Net Total", w: W - 442 },
  ];
  const oCols = rtl ? [...cols].reverse() : cols;

  const drawHeader = () => {
    doc.rect(L, y, W, 22).fill(PDF_DARK);
    doc.fillColor("#FFFFFF").font("B").fontSize(8.5);
    let cx = L;
    for (const c of oCols) {
      drawText(fit(c.label, c.w - 6), cx + 3, y + 6, {
        width: c.w - 6,
        align: "center",
      });
      cx += c.w;
    }
    y += 22;
  };

  drawHeader();

  const items = purchase.items ?? [];
  items.forEach((it, idx) => {
    if (y > doc.page.height - 70) {
      doc.addPage();
      y = 40;
      drawHeader();
    }
    if (idx % 2 === 1) doc.rect(L, y, W, 20).fill(PDF_STRIPE);
    doc.strokeColor(PDF_BORDER).moveTo(L, y + 20).lineTo(L + W, y + 20).stroke();
    doc.fillColor(PDF_DARK).font("R").fontSize(8);

    const vals = {
      med: it.medicineId?.brandName || it.medicineName || "—",
      batch: it.batchNumber || "—",
      exp: formatPdfDate(it.expiryDate),
      qty: String(it.quantity ?? 0),
      unit: formatMinor(it.unitPurchasePriceMinor ?? 0),
      total: `${formatMinor(it.lineNetTotalMinor ?? 0)} ${cur}`,
    };
    let cx = L;
    for (const c of oCols) {
      drawText(fit(vals[c.key], c.w - 6), cx + 3, y + 5, {
        width: c.w - 6,
        align: c.key === "med" ? align : "center",
      });
      cx += c.w;
    }
    y += 20;
  });

  y += 12;
  doc.fillColor(PDF_DARK).font("B").fontSize(11);
  drawText(
    rtl
      ? `الإجمالي النهائي: ${formatMinor(purchase.totalMinor ?? 0)} ${cur}`
      : `Grand Total: ${formatMinor(purchase.totalMinor ?? 0)} ${cur}`,
    L,
    y,
    { width: W, align },
  );

  if (branding.effectiveReceiptFooter || branding.receiptFooter) {
    y += 24;
    doc.fillColor(PDF_GRAY).font("R").fontSize(8.5);
    drawText(
      branding.effectiveReceiptFooter || branding.receiptFooter,
      L,
      y,
      { width: W, align: "center" },
    );
  }

  return toBuffer();
};
