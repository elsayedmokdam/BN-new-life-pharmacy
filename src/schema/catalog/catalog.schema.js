import { z } from "zod";
import { DiscountTypeEnum, PackagingTypeEnum } from "../../common/enum/index.js";
import { generalValidationFields as f } from "../../common/validation.js";
import { validateScannerItemPricing } from "../../modules/accounting/costing.calc.js";

export const searchCatalogSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      barcode: f.optionalText(256),
      hasBarcode: z.enum(["true", "false"]).optional(),
      duplicateOnly: z.enum(["true", "false"]).optional(),
      hasDuplicateBarcode: z.enum(["true", "false"]).optional(),
    }),
    headers: f.header(),
  });

export const catalogBarcodeParamSchema = (lang) =>
  z.object({
    params: z.strictObject({
      code: f.scannedBarcode(lang),
    }),
    query: z.strictObject({
      branchId: f.optionalId(lang),
    }),
    headers: f.header(),
  });

export const catalogScanBodySchema = (lang) =>
  z.object({
    body: z.strictObject({
      barcode: f.scannedBarcode(lang),
      branchId: f.optionalId(lang),
    }),
    headers: f.header(),
  });

export const confirmLinkMedicineSchema = (lang) =>
  z.object({
    body: z.strictObject({
      existingMedicineId: f.optionalId(lang),
      catalogRefId: f.optionalId(lang),
      brandName: z.string().trim().min(2).max(160),
      brandNameAr: f.optionalText(160),
      genericName: f.optionalText(160),
      barcode: f.optionalText(256),
      activeIngredient: f.optionalText(250),
      concentration: f.optionalText(100),
      dosageForm: f.optionalText(100),
      packageSize: f.optionalText(100),
      manufacturer: f.optionalText(200),
      unitOfMeasurement: z.string().trim().max(40).default("box"),
      isStripBased: z.boolean().optional(),
      stripsPerPack: f.positiveInt(lang, { max: 100, name: "Strips per package" }).optional(),
      unitsPerStrip: z.union([f.positiveInt(lang, { max: 1000 }), z.null()]).optional(),
      packagingType: z.enum(Object.values(PackagingTypeEnum)).optional(),
      defaultPurchasePriceMinor: f
        .minor(lang, { min: 0, name: "Default purchase price" })
        .optional(),
      defaultSellingPriceMinor: f
        .minor(lang, { min: 0, name: "Default selling price" })
        .optional(),
      pharmacistDiscountMinor: f.optionalMinor(lang, {
        min: 0,
        name: "Pharmacist discount",
      }),
      pharmacistDiscountType: z
        .enum(Object.values(DiscountTypeEnum))
        .optional(),
      pharmacistDiscountPctBps: f
        .nonNegInt(lang, { max: 10000, name: "Discount percentage" })
        .optional(),
      pricingSource: z
        .enum(["barcode_scan", "ocr_item", "manual"])
        .optional(),
      defaultStripSellingPriceMinor: z
        .union([
          f.minor(lang, { min: 0, name: "Default strip selling price" }),
          z.null(),
        ])
        .optional(),
      minStockThreshold: f.nonNegInt(lang, { max: 100000 }).optional(),
    })
    .superRefine((body, ctx) => {
      const isScannerPriced =
        body.pricingSource === "barcode_scan" ||
        body.pharmacistDiscountMinor !== undefined ||
        body.pharmacistDiscountPctBps !== undefined;
      if (!isScannerPriced) return;

      try {
        validateScannerItemPricing({
          sellingPriceMinor: body.defaultSellingPriceMinor,
          unitPurchasePriceMinor: body.defaultPurchasePriceMinor,
          pharmacistDiscountMinor: body.pharmacistDiscountMinor,
          pharmacistDiscountType: body.pharmacistDiscountType,
          pharmacistDiscountPctBps: body.pharmacistDiscountPctBps,
        });
      } catch (err) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["defaultPurchasePriceMinor"],
          message: err?.message || "Invalid scanner pricing",
        });
      }
    }),
    headers: f.header(),
  });

export const importReferenceCatalogSchema = (lang) =>
  z.object({
    body: z.strictObject({
      source: z.string().trim().min(2).max(80).default("eg_drugs_json"),
      dryRun: z.union([z.boolean(), z.enum(["true", "false"])]).optional(),
      records: z.array(z.record(z.string(), z.any())).optional(),
    }),
    headers: f.header(),
  });
