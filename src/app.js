import cors from "cors";
import express from "express";
import helmet from "helmet";
import morgan from "morgan";
import { CORS_ORIGINS, NODE_ENV } from "./config.js";
import { generateRateLimiter, successResponse } from "./common/utils/index.js";
import { NotFoundException } from "./common/exceptions/index.js";
import { globalErrorHandler } from "./middleware/index.js";
import {
  activityLogController,
  authenticationController,
  barcodeController,
  branchController,
  catalogController,
  customerController,
  dailyClosingController,
  dashboardController,
  deliveryPersonController,
  expenseController,
  fileController,
  inventoryController,
  medicineController,
  notificationController,
  ocrController,
  ownerController,
  payrollController,
  posController,
  purchaseController,
  reportController,
  saleController,
  settingsController,
  shiftController,
  staffController,
  subscriptionController,
  supplierController,
  transactionController,
  whatsappController,
} from "./modules/index.js";

export const createApp = () => {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(cors({ origin: CORS_ORIGINS, credentials: true }));
  if (NODE_ENV !== "test") {
    app.use(morgan(NODE_ENV === "production" ? "combined" : "dev"));
  }
  app.use(generateRateLimiter({ ttl: 5, limit: 1500 }));
  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: true, limit: "2mb" }));

  app.get("/", (req, res) =>
    successResponse({ res, message: "Newlife Pharmacy API" }),
  );
  app.get("/health", (req, res) =>
    successResponse({
      res,
      data: {
        ok: true,
        service: "BN-new-life-pharmacy",
        paymentPolicy: "manual_multi_method",
        supportedPaymentMethods: ["cash", "wallet", "bank_transfer", "visa"],
        externalGateways: false,
      },
    }),
  );

  app.use("/auth", authenticationController);
  app.use("/owners", ownerController);
  app.use("/subscriptions", subscriptionController);
  app.use("/branches", branchController);
  app.use("/staff", staffController);
  app.use("/medicines", medicineController);
  app.use("/catalog", catalogController);
  app.use("/barcodes", barcodeController);
  app.use("/suppliers", supplierController);
  app.use("/customers", customerController);
  app.use("/purchases", purchaseController);
  app.use("/ocr", ocrController);
  app.use("/inventory", inventoryController);
  app.use("/sales", saleController);
  app.use("/delivery-personnel", deliveryPersonController);
  app.use("/pos", posController);
  app.use("/shifts", shiftController);
  app.use("/daily-closing", dailyClosingController);
  app.use("/expenses", expenseController);
  app.use("/payroll", payrollController);
  app.use("/dashboard", dashboardController);
  app.use("/reports", reportController);
  app.use("/notifications", notificationController);
  app.use("/whatsapp", whatsappController);
  app.use("/activity-logs", activityLogController);
  app.use("/settings", settingsController);
  app.use("/files", fileController);
  app.use("/transactions", transactionController);

  app.use("/{*splat}", (req, res, next) => {
    next(NotFoundException({ message: "Route not found" }));
  });
  app.use(globalErrorHandler);
  return app;
};
