// Shared RTL/LTR bilingual PDFKit utilities (reused by supplier statements, employee statements, reports).
import PDFDocument from "pdfkit";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hasArabic, visualRuns } from "../../modules/report/report.format.js";

const FONT_DIR = resolve(
  fileURLToPath(new URL("../../../assets/fonts", import.meta.url)),
);

export const PDF_PRIMARY = "#0F766E";
export const PDF_DARK = "#0F172A";
export const PDF_GRAY = "#64748B";
export const PDF_BORDER = "#CBD5E1";
export const PDF_STRIPE = "#F8FAFC";

export const createBilingualPdf = ({
  title,
  author = "Newlife Pharmacy",
  lang = "ar",
  layout = "portrait",
  size = "A4",
  margin = 36,
}) => {
  const rtl = lang === "ar";
  const doc = new PDFDocument({
    size,
    layout,
    margin,
    bufferPages: true,
    info: { Title: title, Author: author },
  });

  doc.registerFont("R", resolve(FONT_DIR, "NotoNaskhArabic-Regular.ttf"));
  doc.registerFont("B", resolve(FONT_DIR, "NotoNaskhArabic-Bold.ttf"));

  const chunks = [];
  doc.on("data", (c) => chunks.push(c));

  const toBuffer = () =>
    new Promise((resolvePdf, reject) => {
      doc.on("end", () => resolvePdf(Buffer.concat(chunks)));
      doc.on("error", reject);
      doc.end();
    });

  const fit = (str, width) => {
    let s = String(str ?? "");
    if (doc.widthOfString(s) <= width) return s;
    while (s.length > 1 && doc.widthOfString(`${s}…`) > width) {
      s = s.slice(0, -1);
    }
    return `${s}…`;
  };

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

  const L = doc.page.margins.left;
  const W = doc.page.width - L - doc.page.margins.right;
  const align = rtl ? "right" : "left";

  return { doc, rtl, align, L, W, fit, drawText, toBuffer };
};

export const formatPdfDate = (d) =>
  d ? new Date(d).toISOString().slice(0, 10) : "—";

/**
 * Draws a crisp, RTL/LTR-aware branded document header with optional aspect-preserved logo.
 * Never distorts layout or throws if logoBuffer is missing or invalid.
 * Returns the next Y coordinate below the header.
 */
export const drawBrandedPdfHeader = ({
  doc,
  branding = {},
  title,
  subtitle = "",
  rtl = true,
  L,
  W,
  y = 32,
  fit,
  drawText,
}) => {
  const align = rtl ? "right" : "left";
  const displayName =
    branding?.displayName || branding?.businessName || "New Life Pharmacy";
  const commercialName =
    branding?.commercialName && branding.commercialName !== displayName
      ? branding.commercialName
      : null;
  const branchName = branding?.branch?.name || null;
  const contactParts = [
    branding?.effectivePhone || branding?.primaryPhone,
    branding?.effectiveAddress || branding?.address,
  ].filter(Boolean);
  const regParts = [
    branding?.taxRegistrationNumber
      ? `${rtl ? "ض.ر" : "TRN"}: ${branding.taxRegistrationNumber}`
      : null,
    branding?.commercialRegistrationNumber
      ? `${rtl ? "س.ت" : "CR"}: ${branding.commercialRegistrationNumber}`
      : null,
  ].filter(Boolean);

  const hasLogo = Buffer.isBuffer(branding?.logoBuffer) && branding.logoBuffer.length > 0;
  const logoBox = 44;
  const pad = 12;
  const bandHeight = commercialName || contactParts.length || regParts.length ? 76 : 60;

  doc.rect(L, y, W, bandHeight).fill(PDF_PRIMARY);

  let textX = L + pad;
  let textW = W - pad * 2;

  if (hasLogo) {
    const logoX = rtl ? L + W - pad - logoBox : L + pad;
    const logoY = y + Math.round((bandHeight - logoBox) / 2);
    try {
      doc
        .save()
        .roundedRect(logoX - 2, logoY - 2, logoBox + 4, logoBox + 4, 6)
        .fill("#FFFFFF")
        .restore();
      doc.image(branding.logoBuffer, logoX, logoY, {
        fit: [logoBox, logoBox],
        align: "center",
        valign: "center",
      });
      if (rtl) {
        textW = W - pad * 2 - logoBox - 12;
      } else {
        textX = L + pad + logoBox + 12;
        textW = W - pad * 2 - logoBox - 12;
      }
    } catch {
      // Graceful fallback to clean text header if image decode fails
    }
  }

  let cy = y + 9;
  doc.fillColor("#FFFFFF").font("B").fontSize(14);
  const headerLine = branchName ? `${displayName} — ${branchName}` : displayName;
  drawText(fit(headerLine, textW), textX, cy, { width: textW, align });
  cy += 19;

  doc.font("B").fontSize(10.5).fillColor("#E2F8F5");
  drawText(fit(title, textW), textX, cy, { width: textW, align });
  cy += 15;

  const metaLine = [commercialName, ...contactParts, ...regParts]
    .filter(Boolean)
    .join("  |  ");
  if (metaLine) {
    doc.font("R").fontSize(8).fillColor("#CCFBF1");
    drawText(fit(metaLine, textW), textX, cy, { width: textW, align });
    cy += 12;
  }

  if (subtitle) {
    doc.font("R").fontSize(8).fillColor("#E2F8F5");
    drawText(fit(subtitle, textW), textX, cy, { width: textW, align });
  }

  return y + bandHeight + 12;
};
