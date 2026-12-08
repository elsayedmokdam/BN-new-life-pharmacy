import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import {
  CustomerTypeEnum,
  DeliveryCollectionStatusEnum,
  DeliveryStatusEnum,
  ReturnConditionEnum,
  SaleInvoiceTypeEnum,
  SaleStatusEnum,
  SaleUnitEnum,
} from "../../common/enum/index.js";

const paymentLineSchema = (lang) =>
  z.strictObject({
    paymentMethod: f.paymentMethod(lang),
    amountMinor: f.minor(lang, { min: 1, name: "Payment amount" }),
    referenceNumber: f.optionalText(100),
  });

export const posScanSchema = (lang) =>
  z.object({
    body: z.strictObject({
      barcode: f.scannedBarcode(lang),
      branchId: f.mongoId(lang),
      requestedPackages: f
        .positiveInt(lang, { max: 1000, name: "Requested packages" })
        .default(1),
    }),
    headers: f.header(),
  });

export const createSaleSchema = (lang) =>
  z.object({
    body: z.strictObject({
      branchId: f.mongoId(lang),
      customerId: f.optionalId(lang),
      customer: z
        .strictObject({
          phone: f.phone(lang),
          name: f.optionalText(120),
          customerType: z.enum(Object.values(CustomerTypeEnum)).optional(),
          address: f.optionalText(300),
        })
        .optional(),
      items: z
        .array(
          z
            .strictObject({
              medicineId: f.optionalId(lang),
              catalogRefId: f.optionalId(lang),
              quantity: f.positiveInt(lang, { max: 10000 }),
              saleUnit: z.enum(Object.values(SaleUnitEnum)).optional(),
              saleQuantity: f.positiveInt(lang, { max: 10000 }).optional(),
              discountMinor: f.minor(lang, { min: 0, name: "Item discount" }).default(0),
              customUnitSellingPriceMinor: f
                .minor(lang, { min: 1, name: "Unit selling price" })
                .optional(),
              scannedBarcode: f.optionalText(64),
              packageUnit: f.optionalText(40),
              conversionFactor: f
                .positiveInt(lang, { max: 10000, name: "Conversion factor" })
                .optional(),
            })
            .refine((it) => Boolean(it.medicineId) || Boolean(it.catalogRefId), {
              message: "Each sale item must reference a medicine or catalog entry",
              path: ["medicineId"],
            }),
        )
        .min(1, "Add at least one medicine to the sale")
        .max(200),
      allowOutOfStockSale: z.boolean().optional().default(false),
      confirmedOutOfStockItems: z
        .array(
          z
            .strictObject({
              medicineId: f.optionalId(lang),
              catalogRefId: f.optionalId(lang),
              confirmedShortageBaseQty: f.positiveInt(lang, {
                max: 10000,
                name: "Confirmed shortage quantity",
              }),
              shortageUnitCostMinor: f
                .minor(lang, { min: 1, name: "Unit purchase cost" })
                .optional(),
            })
            .refine((it) => Boolean(it.medicineId) || Boolean(it.catalogRefId), {
              message: "Confirmed shortage item must identify a medicine or catalog entry",
            }),
        )
        .max(200)
        .optional(),
      invoiceDiscountMinor: f
        .minor(lang, { min: 0, name: "Invoice discount" })
        .default(0),
      invoiceDiscountType: z.enum(["percent", "amount"]).optional(),
      invoiceDiscountValue: f.nonNegInt(lang, { max: 100000000 }).optional(),
      discountReason: f.optionalText(300),
      discountApprover: z
        .strictObject({
          email: f.email(lang),
          password: z.string().min(1).max(128),
        })
        .optional(),
      paymentMethod: f.paymentMethod(lang).optional(),
      payments: z.array(paymentLineSchema(lang)).max(10).optional(),
      cashReceivedMinor: f.minor(lang, { min: 0, name: "Cash received" }).default(0),
      applyCustomerCredit: z.boolean().optional(),
      transferOverpaymentToCredit: z.boolean().optional(),
      allowPartialPayment: z.boolean().optional(),
      invoiceType: z
        .enum(Object.values(SaleInvoiceTypeEnum))
        .default(SaleInvoiceTypeEnum.IMMEDIATE),
      dispatchNow: z.boolean().optional().default(false),
      deliveryAssigneeId: f.optionalId(lang),
      deliveryAddress: f.optionalText(400),
      deliveryPhone: f.optionalPhone(lang),
      deliveryFeeMinor: f.minor(lang, { min: 0, name: "Delivery fee" }).default(0),
      deliveryNotes: f.optionalText(1000),
      notes: f.optionalText(1000),
      prescriptionScanId: f.optionalId(lang),
      idempotencyKey: f.optionalText(64),
    }).superRefine((body, ctx) => {
      if (body.invoiceType !== SaleInvoiceTypeEnum.DELIVERY) return;
      if (Array.isArray(body.payments) && body.payments.length > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["payments"],
          message:
            "Delivery invoices cannot accept upfront payments at creation; record payment via Pending Delivery Invoices reconciliation",
        });
      }
      if ((body.cashReceivedMinor ?? 0) > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["cashReceivedMinor"],
          message:
            "Delivery invoices cannot record upfront cash received at creation",
        });
      }
      if (body.applyCustomerCredit) {
        ctx.addIssue({
          code: "custom",
          path: ["applyCustomerCredit"],
          message:
            "Delivery invoices cannot apply customer account credit at creation",
        });
      }
      if (body.transferOverpaymentToCredit) {
        ctx.addIssue({
          code: "custom",
          path: ["transferOverpaymentToCredit"],
          message:
            "Delivery invoices cannot transfer overpayment to credit at creation",
        });
      }
      if (body.allowPartialPayment) {
        ctx.addIssue({
          code: "custom",
          path: ["allowPartialPayment"],
          message:
            "Delivery invoices remain pending courier collection; immediate partial settlement is not allowed at creation",
        });
      }
    }),
    headers: f.header(),
  });

export const searchReturnableSalesSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      medicineId: f.optionalId(lang),
      medicineName: f.optionalText(120),
      q: f.optionalText(120),
      barcode: f.optionalText(256),
      invoiceNumber: f.optionalText(60),
      customerId: f.optionalId(lang),
      customerPhone: f.optionalText(32),
      branchId: f.optionalId(lang),
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
    }),
    headers: f.header(),
  });

export const salePdfSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    query: z
      .strictObject({
        lang: z.enum(["ar", "en"]).optional(),
        format: z.enum(["a4", "thermal"]).optional(),
      })
      .optional(),
    headers: f.header(),
  });

export const listSalesSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      shiftId: f.optionalId(lang),
      cashierId: f.optionalId(lang),
      status: z.enum(Object.values(SaleStatusEnum)).optional(),
      invoiceType: z.enum(Object.values(SaleInvoiceTypeEnum)).optional(),
      deliveryStatus: z.enum(Object.values(DeliveryStatusEnum)).optional(),
      collectionStatus: z.enum(Object.values(DeliveryCollectionStatusEnum)).optional(),
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
    }),
    headers: f.header(),
  });

export const verifySalesReturnSchema = (lang) =>
  z.object({
    body: z.strictObject({
      invoiceNumber: z.string().trim().min(2).max(60),
      customerPhone: f.optionalPhone(lang),
    }),
    headers: f.header(),
  });

export const resolveReturnInspectionSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      outcome: z.enum(["restocked_sellable", "damaged", "expired", "opened"]),
      notes: f.optionalText(1000),
    }),
    headers: f.header(),
  });

export const createReturnSchema = (lang) =>
  z.object({
    body: z.strictObject({
      salesInvoiceId: f.mongoId(lang),
      customerPhone: f.optionalPhone(lang),
      items: z
        .array(
          z.strictObject({
            salesInvoiceItemId: f.mongoId(lang),
            quantity: f.positiveInt(lang, { max: 10000 }),
            returnUnit: z.enum(Object.values(SaleUnitEnum)).optional(),
            returnUnitQuantity: f.positiveInt(lang, { max: 10000 }).optional(),
            condition: z.enum(Object.values(ReturnConditionEnum)),
          }),
        )
        .min(1, "Select at least one item to return")
        .max(200),
      paymentMethod: f.paymentMethod(lang).optional(),
      refundPayments: z.array(paymentLineSchema(lang)).max(10).optional(),
      refundToCustomerCreditMinor: f
        .minor(lang, { min: 0, name: "Refund to customer credit" })
        .optional(),
      refundOverrideReason: f.optionalText(500),
      reason: z.string().trim().min(3, "Return reason is required").max(1000),
      idempotencyKey: f.optionalText(64),
    }),
    headers: f.header(),
  });

export const posSmartSearchSchema = (lang) =>
  z.object({
    query: z.strictObject({
      branchId: f.mongoId(lang),
      q: z.string().trim().min(2).max(120),
      limit: z.coerce.number().int().min(1).max(25).optional(),
      includeSimilar: z.enum(["true", "false"]).optional(),
    }),
    headers: f.header(),
  });

export const listReturnsSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      branchId: f.optionalId(lang),
      salesInvoiceId: f.optionalId(lang),
      from: f.optionalDate(lang),
      to: f.optionalDate(lang),
    }),
    headers: f.header(),
  });
