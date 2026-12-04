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
