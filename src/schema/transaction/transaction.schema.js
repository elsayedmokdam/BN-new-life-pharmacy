import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";

export const TRANSACTION_STATUS_TYPES = [
  "sale",
  "purchase",
  "sales_return",
  "purchase_return",
  "customer_collection",
  "delivery_collection",
  "customer_adjustment",
  "daily_closing",
  "shift_handover",
  "stock_transfer",
];

export const transactionStatusQuerySchema = () =>
  z.object({
    query: z.strictObject({
      type: z.enum(TRANSACTION_STATUS_TYPES),
      idempotencyKey: z.string().trim().min(4).max(120),
    }),
    headers: f.header(),
  });
