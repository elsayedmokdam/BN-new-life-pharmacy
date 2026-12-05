import PDFDocument from "pdfkit";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ReportKindEnum as K } from "../../common/enum/index.js";
import { tt } from "./report.labels.js";
import { hasArabic, money, visualRuns } from "./report.format.js";

const FONT_DIR = resolve(
  fileURLToPath(new URL("../../../assets/fonts", import.meta.url)),
);
const PRIMARY = "#0F766E";
const GRAY = "#64748B";

const fit = (doc, text, width) => {
  let s = String(text ?? "");
  if (doc.widthOfString(s) <= width) return s;
  while (s.length > 1 && doc.widthOfString(`${s}…`) > width) s = s.slice(0, -1);
  return `${s}…`;
};

export const buildPdf = (r, lang = "ar") =>
  new Promise((resolvePdf, reject) => {
    const rtl = lang === "ar";
    const doc = new PDFDocument({
      size: "A4",
      layout: "landscape",
      margin: 32,
      bufferPages: true,
      info: {
        Title: `${r.businessName} - ${tt(lang, r.kind)}`,
        Author: r.businessName,
      },
    });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolvePdf(Buffer.concat(chunks)));
    doc.on("error", reject);

    doc.registerFont("R", resolve(FONT_DIR, "NotoNaskhArabic-Regular.ttf"));
    doc.registerFont("B", resolve(FONT_DIR, "NotoNaskhArabic-Bold.ttf"));

    const L = doc.page.margins.left;
    const W = doc.page.width - L - doc.page.margins.right;
    const align = rtl ? "right" : "left";
    const T = (k) => tt(lang, k);

    const text = (s, x, y, o = {}) => {
      const str = String(s ?? "");
      if (!hasArabic(str))
        return doc.text(str, x, y, { lineBreak: false, ...o });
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

    const header = () => {
      const y = doc.page.margins.top;
      const b = r.branding ?? {};
      const displayName = b.displayName || r.businessName || "New Life Pharmacy";
      const branchLabel = b.branch?.name ? ` — ${b.branch.name}` : "";
      const hasLogo = Buffer.isBuffer(b.logoBuffer) && b.logoBuffer.length > 0;
      const logoBox = 38;
      let textX = L;
      let textW = W;

      if (hasLogo) {
        try {
          const logoX = rtl ? L + W - logoBox : L;
          doc.image(b.logoBuffer, logoX, y, {
            fit: [logoBox, logoBox],
            align: "center",
            valign: "center",
          });
          if (rtl) {
            textW = W - logoBox - 10;
          } else {
            textX = L + logoBox + 10;
            textW = W - logoBox - 10;
          }
        } catch {
          /* graceful text fallback */
        }
      }

      doc.font("B").fontSize(16).fillColor(PRIMARY);
      text(fit(doc, `${displayName}${branchLabel}`, textW), textX, y, {
        width: textW,
        align,
      });
      doc.font("B").fontSize(12).fillColor("#0F172A");
      text(fit(doc, T(r.kind), textW), textX, y + 22, { width: textW, align });
      const subParts = [
        b.commercialName && b.commercialName !== displayName
          ? b.commercialName
          : null,
        b.effectivePhone || b.primaryPhone,
        b.taxRegistrationNumber
          ? `${rtl ? "الرقم الضريبي" : "TRN"}: ${b.taxRegistrationNumber}`
          : null,
      ].filter(Boolean);
      const lineY = subParts.length ? y + 54 : y + 44;
      if (subParts.length) {
        doc.font("R").fontSize(8.5).fillColor(GRAY);
        text(fit(doc, subParts.join("  |  "), textW), textX, y + 38, {
          width: textW,
          align,
        });
      }
      doc
        .moveTo(L, lineY)
        .lineTo(L + W, lineY)
        .lineWidth(1)
        .stroke("#CBD5E1");
      return lineY + 8;
    };

    let y = header();
    doc.font("R").fontSize(9).fillColor(GRAY);
    if (r.period?.from) {
      text(`${T("period")}: ${r.period.from} / ${r.period.to}`, L, y, {
        width: W,
        align,
      });
      y += 14;
    }
    text(
      `${T("generatedAt")}: ${r.generatedAt.slice(0, 16).replace("T", " ")} (${r.timezone})`,
      L,
      y,
      { width: W, align },
    );
    y += 18;

    // Summary KPIs grid
    const s = r.summary ?? {};
    const keys = [
      "cashSalesMinor",
      "netSalesRevenueMinor",
      "cogsMinor",
      "grossProfitMinor",
      "totalExpensesMinor",
      "netProfitMinor",
      "totalPurchasesMinor",
      "totalInventoryValueMinor",
    ].filter((k) => s[k] !== undefined);

    const colW = W / 2 - 8;
    const cellH = 26;
    keys.slice(0, 8).forEach((k, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const cx = rtl ? L + W - colW - col * (colW + 16) : L + col * (colW + 16);
      const cy = y + row * (cellH + 4);
      doc.roundedRect(cx, cy, colW, cellH, 4).fill("#F0FDFA");
      doc.font("R").fontSize(8).fillColor(GRAY);
      text(T(k), cx + 8, cy + 3, { width: colW - 16, align });
      doc.font("B").fontSize(10).fillColor("#0F172A");
      text(`${money(s[k])} ${r.currency}`, cx + 8, cy + 13, {
        width: colW - 16,
        align,
      });
    });
    y += Math.ceil(Math.min(keys.length, 8) / 2) * (cellH + 4) + 10;

    // Details Table
    const bottom = () => doc.page.height - doc.page.margins.bottom - 20;
    const drawTable = (columns, rows) => {
      const rowH = 17;
      const totalW = columns.reduce((a, c) => a + c.w, 0);
      const cols = (rtl ? [...columns].reverse() : columns).map((c) => ({
        ...c,
        w: (c.w / totalW) * W,
      }));
      const head = () => {
        let x = L;
        doc.rect(L, y, W, rowH + 3).fill(PRIMARY);
        doc.font("B").fontSize(7.5).fillColor("#FFFFFF");
        cols.forEach((c) => {
          text(fit(doc, c.label, c.w - 6), x + 3, y + 5, {
            width: c.w - 6,
            align: "center",
          });
          x += c.w;
        });
        y += rowH + 3;
      };
      head();
      rows.forEach((row, idx) => {
        if (y + rowH > bottom()) {
          doc.addPage();
          y = header();
          head();
        }
        if (idx % 2 === 0) doc.rect(L, y, W, rowH).fill("#F8FAFC");
        let x = L;
        doc.font("R").fontSize(7.5).fillColor("#0F172A");
        cols.forEach((c) => {
          const val = fit(doc, c.get(row), c.w - 6);
          text(val, x + 3, y + 5, {
            width: c.w - 6,
            align: c.num ? (rtl ? "left" : "right") : align,
          });
          x += c.w;
        });
        y += rowH;
      });
    };

    if (!r.rows.length) {
      doc.font("R").fontSize(10).fillColor(GRAY);
      text(T("noData"), L, y, { width: W, align: "center" });
    } else if (r.kind === K.HANDOVERS) {
      drawTable(
        [
          { label: T("date"), w: 1.5, get: (x) => x.date },
          { label: T("branch"), w: 2, get: (x) => x.branch },
          { label: T("employee"), w: 2, get: (x) => x.employee },
          { label: T("expected"), w: 1.5, get: (x) => money(x.expectedMinor), num: true },
          { label: T("actual"), w: 1.5, get: (x) => money(x.actualMinor), num: true },
          { label: T("difference"), w: 1.5, get: (x) => money(x.differenceMinor), num: true },
          { label: T("status"), w: 1.2, get: (x) => T(x.status) },
        ],
        r.rows,
      );
    } else if (r.kind === K.INVENTORY_VALUATION) {
      drawTable(
        [
          { label: T("branch"), w: 2, get: (x) => x.branch },
          { label: T("medicine"), w: 3, get: (x) => x.medicine },
          { label: T("quantity"), w: 1, get: (x) => String(x.quantity), num: true },
          { label: T("cogs"), w: 1.5, get: (x) => money(x.unitCostMinor), num: true },
          { label: T("amount"), w: 1.8, get: (x) => money(x.amountMinor), num: true },
        ],
        r.rows,
      );
    } else if (r.kind === K.EXPENSES) {
      drawTable(
        [
          { label: T("date"), w: 1.4, get: (x) => x.date },
          { label: T("branch"), w: 1.8, get: (x) => x.branch },
          {
            label: T("category"),
            w: 1.8,
            get: (x) => (rtl ? x.categoryAr || x.category : x.category),
          },
          { label: T("employee"), w: 1.6, get: (x) => x.employee },
          { label: T("notes"), w: 3.0, get: (x) => x.notes ?? x.otherDescription ?? "" },
          { label: T("amount"), w: 1.5, get: (x) => money(x.amountMinor), num: true },
        ],
        r.rows,
      );
    } else if (r.kind === K.PROFIT || r.kind === K.BRANCH_COMPARISON) {
      drawTable(
        [
          { label: T("branch"), w: 2.5, get: (x) => x.branch ?? x.branchName },
          { label: T("cashSalesMinor"), w: 1.8, get: (x) => money(x.cashSalesMinor), num: true },
          { label: T("cogs"), w: 1.6, get: (x) => money(x.cogsMinor), num: true },
          { label: T("grossProfitMinor"), w: 1.8, get: (x) => money(x.grossProfitMinor), num: true },
          { label: T("totalExpensesMinor"), w: 1.6, get: (x) => money(x.totalExpensesMinor), num: true },
          { label: T("netProfitMinor"), w: 1.8, get: (x) => money(x.netProfitMinor), num: true },
        ],
        r.rows,
      );
    } else {
      drawTable(
        [
          { label: T("invoiceNumber"), w: 1.8, get: (x) => x.invoiceNumber ?? x.category ?? "-" },
          { label: T("date"), w: 1.5, get: (x) => x.date ?? "-" },
          { label: T("branch"), w: 2, get: (x) => x.branch ?? "-" },
          { label: T("employee"), w: 2, get: (x) => x.employee ?? x.supplier ?? "-" },
          { label: T("amount"), w: 1.8, get: (x) => money(x.amountMinor), num: true },
          { label: T("notes"), w: 2.2, get: (x) => x.notes ?? x.status ?? "" },
        ],
        r.rows,
      );
    }

    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0;
      doc.font("R").fontSize(8).fillColor(GRAY);
      text(`${T("page")} ${i + 1} ${T("of")} ${range.count}`, L, doc.page.height - 24, {
        width: W,
        align: "center",
      });
    }
    doc.end();
  });
