import ExcelJS from "exceljs";
import { ReportKindEnum as K } from "../../common/enum/index.js";
import { tt } from "./report.labels.js";

const HEADER_FILL = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FF0F766E" },
};
const MONEY = "#,##0.00;[Red]-#,##0.00";
const major = (minor) => (minor ?? 0) / 100;

const styleHeader = (row) => {
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  row.height = 24;
  row.eachCell((c) => (c.fill = HEADER_FILL));
};

export const buildExcel = async (r, lang = "ar") => {
  const wb = new ExcelJS.Workbook();
  const b = r.branding ?? {};
  const displayName = b.displayName || r.businessName || "New Life Pharmacy";
  wb.creator = displayName;
  wb.created = new Date(r.generatedAt);
  const rtl = lang === "ar";

  // Summary Sheet
  const ws = wb.addWorksheet(tt(lang, "summary"), {
    views: [{ rightToLeft: rtl }],
  });
  ws.getColumn(1).width = 42;
  ws.getColumn(2).width = 28;

  const titleRow = b.branch?.name ? `${displayName} — ${b.branch.name}` : displayName;
  ws.addRow([titleRow]).font = { bold: true, size: 16 };
  if (b.commercialName && b.commercialName !== displayName) {
    ws.addRow([b.commercialName]).font = { italic: true, size: 11 };
  }
  const contactLine = [
    b.effectivePhone || b.primaryPhone,
    b.effectiveAddress || b.address,
    b.taxRegistrationNumber ? `TRN: ${b.taxRegistrationNumber}` : null,
  ]
    .filter(Boolean)
    .join(" | ");
  if (contactLine) {
    ws.addRow([contactLine]).font = { size: 10, color: { argb: "FF64748B" } };
  }
  ws.addRow([tt(lang, r.kind)]).font = { bold: true, size: 13 };
  if (r.period?.from) {
    ws.addRow([tt(lang, "from"), r.period.from]);
    ws.addRow([tt(lang, "to"), r.period.to]);
  }
  ws.addRow([tt(lang, "generatedAt"), r.generatedAt.slice(0, 16).replace("T", " ")]);
  ws.addRow([]);

  if (Buffer.isBuffer(b.logoBuffer) && b.logoBuffer.length > 0 && b.logoExt) {
    try {
      const imageId = wb.addImage({
        buffer: b.logoBuffer,
        extension: b.logoExt === "png" ? "png" : "jpeg",
      });
      ws.addImage(imageId, {
        tl: { col: 2, row: 0 },
        ext: { width: 64, height: 64 },
      });
    } catch {
      /* fallback cleanly if logo buffer cannot be embedded */
    }
  }

  const s = r.summary ?? {};
  const summaryKeys = [
    "cashSalesMinor",
    "cashRefundsMinor",
    "netSalesRevenueMinor",
    "cogsMinor",
    "grossProfitMinor",
    "totalExpensesMinor",
    "inventoryLossesMinor",
    "netProfitMinor",
    "totalPurchasesMinor",
    "totalInventoryValueMinor",
    "slowStockValueMinor",
    "expiredValueMinor",
  ];
  for (const k of summaryKeys) {
    if (s[k] !== undefined) {
      const row = ws.addRow([tt(lang, k), major(s[k])]);
      row.getCell(1).font = { bold: true };
      row.getCell(2).numFmt = MONEY;
    }
  }

  // Details Sheet
  const ds = wb.addWorksheet(tt(lang, "details"), {
    views: [{ state: "frozen", ySplit: 1, rightToLeft: rtl }],
  });

  if (r.kind === K.HANDOVERS) {
    ds.columns = [
      { header: tt(lang, "date"), key: "date", width: 14 },
      { header: tt(lang, "branch"), key: "branch", width: 22 },
      { header: tt(lang, "employee"), key: "employee", width: 22 },
      { header: tt(lang, "expected"), key: "expected", width: 16, style: { numFmt: MONEY } },
      { header: tt(lang, "actual"), key: "actual", width: 16, style: { numFmt: MONEY } },
      { header: tt(lang, "difference"), key: "diff", width: 16, style: { numFmt: MONEY } },
      { header: tt(lang, "status"), key: "status", width: 14 },
      { header: tt(lang, "notes"), key: "notes", width: 28 },
    ];
    styleHeader(ds.getRow(1));
    r.rows.forEach((x) =>
      ds.addRow({
        date: x.date,
        branch: x.branch,
        employee: x.employee,
        expected: major(x.expectedMinor),
        actual: major(x.actualMinor),
        diff: major(x.differenceMinor),
        status: tt(lang, x.status),
        notes: x.notes,
      }),
    );
  } else if (r.kind === K.INVENTORY_VALUATION) {
    ds.columns = [
      { header: tt(lang, "branch"), key: "branch", width: 22 },
      { header: tt(lang, "medicine"), key: "medicine", width: 28 },
      { header: tt(lang, "quantity"), key: "quantity", width: 12 },
      { header: tt(lang, "cogs"), key: "unitCost", width: 16, style: { numFmt: MONEY } },
      { header: tt(lang, "amount"), key: "value", width: 16, style: { numFmt: MONEY } },
      { header: tt(lang, "status"), key: "status", width: 14 },
    ];
    styleHeader(ds.getRow(1));
    r.rows.forEach((x) =>
      ds.addRow({
        branch: x.branch,
        medicine: x.medicine,
        quantity: x.quantity,
        unitCost: major(x.unitCostMinor),
        value: major(x.amountMinor),
        status: x.status,
      }),
    );
  } else if (r.kind === K.PROFIT || r.kind === K.BRANCH_COMPARISON) {
    ds.columns = [
      { header: tt(lang, "branch"), key: "branch", width: 24 },
      { header: tt(lang, "cashSalesMinor"), key: "sales", width: 18, style: { numFmt: MONEY } },
      { header: tt(lang, "cogs"), key: "cogs", width: 16, style: { numFmt: MONEY } },
      { header: tt(lang, "grossProfitMinor"), key: "gross", width: 18, style: { numFmt: MONEY } },
      { header: tt(lang, "totalExpensesMinor"), key: "exp", width: 18, style: { numFmt: MONEY } },
      { header: tt(lang, "netProfitMinor"), key: "net", width: 18, style: { numFmt: MONEY } },
    ];
    styleHeader(ds.getRow(1));
    r.rows.forEach((x) =>
      ds.addRow({
        branch: x.branch ?? x.branchName,
        sales: major(x.cashSalesMinor),
        cogs: major(x.cogsMinor),
        gross: major(x.grossProfitMinor),
        exp: major(x.totalExpensesMinor),
        net: major(x.netProfitMinor),
      }),
    );
  } else {
    ds.columns = [
      { header: tt(lang, "invoiceNumber"), key: "invoiceNumber", width: 16 },
      { header: tt(lang, "date"), key: "date", width: 14 },
      { header: tt(lang, "branch"), key: "branch", width: 22 },
      { header: tt(lang, "employee"), key: "employee", width: 20 },
      { header: tt(lang, "amount"), key: "amount", width: 16, style: { numFmt: MONEY } },
      { header: tt(lang, "notes"), key: "notes", width: 28 },
    ];
    styleHeader(ds.getRow(1));
    r.rows.forEach((x) =>
      ds.addRow({
        invoiceNumber: x.invoiceNumber ?? x.category ?? "-",
        date: x.date ?? "-",
        branch: x.branch ?? "-",
        employee: x.employee ?? x.supplier ?? "-",
        amount: major(x.amountMinor),
        notes: x.notes ?? x.status ?? "",
      }),
    );
  }

  return wb.xlsx.writeBuffer();
};
