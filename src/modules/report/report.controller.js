import { Router } from "express";
import { ReportKindEnum as K, RoleEnum } from "../../common/enum/index.js";
import { successResponse } from "../../common/utils/index.js";
import {
  authenticationMiddleware as authentication,
  authorizationMiddleware as authorization,
  subscriptionGuardMiddleware as subscriptionGuard,
  validationMiddleware as validation,
} from "../../middleware/index.js";
import {
  reportExportSchema,
  reportQuerySchema,
} from "../../schema/report/report.schema.js";
import { buildExcel } from "./report.excel.js";
import { buildPdf } from "./report.pdf.js";
import { buildReport, MAX_EXPORT_ROWS } from "./report.service.js";

// OWNER ONLY: Staff and Super Admin are strictly prohibited from pharmacy financial reports (BR-13).
const router = Router();
router.use(authentication(), authorization(RoleEnum.OWNER));

const mount = (path, kind) =>
  router.get(path, validation(reportQuerySchema), async (req, res) =>
    successResponse({
      res,
      data: await buildReport(kind, req.validated.query, req.user),
    }),
  );

mount("/sales", K.SALES);
mount("/purchases", K.PURCHASES);
mount("/profit", K.PROFIT);
mount("/expenses", K.EXPENSES);
mount("/inventory-valuation", K.INVENTORY_VALUATION);
mount("/handovers", K.HANDOVERS);
mount("/returns", K.RETURNS);
router.get(
  "/branch-comparison",
  subscriptionGuard({ feature: "multiBranchAnalytics", write: false }),
  validation(reportQuerySchema),
  async (req, res) =>
    successResponse({
      res,
      data: await buildReport(K.BRANCH_COMPARISON, req.validated.query, req.user),
    }),
);
mount("/staff-performance", K.STAFF_PERFORMANCE);
mount("/delivery-performance", K.DELIVERY_PERFORMANCE);
mount("/supplier-ledger", K.SUPPLIER_LEDGER);
mount("/attendance", K.ATTENDANCE);

const fileName = (r, ext) =>
  `${r.kind}-${r.period?.from ?? new Date().toISOString().slice(0, 10)}.${ext}`;

router.get("/export/pdf", validation(reportExportSchema), async (req, res) => {
  const { report, ...q } = req.validated.query;
  const data = await buildReport(report, q, req.user, {
    maxRows: MAX_EXPORT_ROWS,
    forExport: true,
  });
  const buffer = await buildPdf(data, q.lang ?? "ar");
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${fileName(data, "pdf")}"`,
  );
  res.send(buffer);
});

router.get("/export/excel", validation(reportExportSchema), async (req, res) => {
  const { report, ...q } = req.validated.query;
  const data = await buildReport(report, q, req.user, {
    maxRows: MAX_EXPORT_ROWS,
    forExport: true,
  });
  const buffer = await buildExcel(data, q.lang ?? "ar");
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${fileName(data, "xlsx")}"`,
  );
  res.send(Buffer.from(buffer));
});

export default router;
