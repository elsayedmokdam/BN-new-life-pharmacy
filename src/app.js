import cors from "cors";
import express from "express";
import helmet from "helmet";
import mongoose from "mongoose";
import morgan from "morgan";
import { CORS_ORIGINS, NODE_ENV } from "./config.js";
import { generateRateLimiter, successResponse } from "./common/utils/index.js";
import { NotFoundException } from "./common/exceptions/index.js";
import { globalErrorHandler } from "./middleware/index.js";
import { requestIdMiddleware } from "./middleware/requestId.middleware.js";
import {
  activityLogController,
  aiAssistantController,
  announcementController,
  authenticationController,
  barcodeController,
  branchController,
  catalogController,
  customerController,
  dailyClosingController,
  dashboardController,
  deliveryPersonController,
  expenseController,
  feedbackController,
  fileController,
  inventoryController,
  marketplaceController,
  medicineController,
  notificationController,
  ocrController,
  onboardingController,
  ownerController,
  payrollController,
  platformServiceController,
  posController,
  prescriptionController,
  purchaseController,
  reportController,
  saleController,
  settingsController,
  shiftController,
  staffController,
  subscriptionController,
  supplierController,
  supportController,
  transactionController,
  upgradeRequestController,
  whatsappController,
} from "./modules/index.js";

export const createApp = () => {
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(requestIdMiddleware);
  app.use(helmet());
  app.use(cors({ origin: CORS_ORIGINS, credentials: true }));
  if (NODE_ENV !== "test") {
    app.use(morgan(NODE_ENV === "production" ? "combined" : "dev"));
  }
  app.use(generateRateLimiter({ ttl: 5, limit: 1500 }));
  app.use(
    express.json({
      limit: "2mb",
      verify: (req, _res, buf) => {
        // Preserve raw request bytes for cryptographic Meta Webhook HMAC-SHA256 verification
        if (buf?.length) {
          req.rawBody = buf;
        }
      },
    }),
  );
  app.use(express.urlencoded({ extended: true, limit: "2mb" }));

  // Defense-in-depth: reject MongoDB query operator injection ($-prefixed or bracketed [$op] keys) in req.query
  const hasMongoOperatorKey = (val, depth = 0) => {
    if (!val || typeof val !== "object" || depth > 5) return false;
    for (const [k, v] of Object.entries(val)) {
      if (k.startsWith("$") || k.includes("[$") || k.includes("\0")) return true;
      if (v && typeof v === "object" && hasMongoOperatorKey(v, depth + 1)) {
        return true;
      }
    }
    return false;
  };
  app.use((req, res, next) => {
    if (hasMongoOperatorKey(req.query)) {
      return res.status(400).json({
        message: "Invalid query parameters",
        code: "INVALID_QUERY_OPERATOR",
        status: 400,
        requestId: req.requestId || undefined,
      });
    }
    return next();
  });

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

  app.get("/health/ready", async (req, res) => {
    const dbReady = mongoose.connection.readyState === 1;
    let pingOk = false;
    if (dbReady && mongoose.connection.db) {
      try {
        await mongoose.connection.db.admin().ping();
        pingOk = true;
      } catch {
        pingOk = false;
      }
    }
    const ok = dbReady && pingOk;
    return res.status(ok ? 200 : 503).json({
      message: ok ? "ready" : "degraded",
      data: {
        ok,
        database: ok ? "connected" : "degraded",
        requestId: req.requestId,
        timestamp: new Date().toISOString(),
      },
    });
  });

  app.use("/auth", authenticationController);
  app.use("/owners", ownerController);
  app.use("/subscriptions", subscriptionController);
  app.use("/upgrade-requests", upgradeRequestController);
  app.use("/support", supportController);
  app.use("/announcements", announcementController);
  app.use("/feedback", feedbackController);
  app.use("/platform-services", platformServiceController);
  app.use("/marketplace", marketplaceController);
  app.use("/ai-assistant", aiAssistantController);
  app.use("/branches", branchController);
  app.use("/staff", staffController);
  app.use("/medicines", medicineController);
  app.use("/catalog", catalogController);
  app.use("/barcodes", barcodeController);
  app.use("/suppliers", supplierController);
  app.use("/customers", customerController);
  app.use("/purchases", purchaseController);
  app.use("/ocr", ocrController);
  app.use("/prescriptions", prescriptionController);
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
  app.use("/onboarding", onboardingController);
  app.use("/files", fileController);
  app.use("/transactions", transactionController);

  app.use("/{*splat}", (req, res, next) => {
    next(NotFoundException({ message: "Route not found" }));
  });
  app.use(globalErrorHandler);
  return app;
};
