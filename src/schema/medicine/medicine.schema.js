import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";
import {
  BarcodeFormatEnum,
  BarcodeSourceEnum,
  BarcodeTypeEnum,
  MedicineDataSourceEnum,
  MedicineRegistrationStatusEnum,
  MedicineStatusEnum,
  MedicineVerificationStatusEnum,
  PackagingTypeEnum,
} from "../../common/enum/index.js";

export const listMedicinesSchema = (lang) =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
      barcode: z.string().trim().max(256).optional(),
      dosageForm: z.string().trim().max(80).optional(),
      status: z.enum(Object.values(MedicineStatusEnum)).optional(),
      verificationStatus: z
        .enum(Object.values(MedicineVerificationStatusEnum))
        .optional(),
      dataSource: z.enum(Object.values(MedicineDataSourceEnum)).optional(),
    }),
    headers: f.header(),
  });

export const lookupMedicineSchema = (lang) =>
  z.object({
    query: z.strictObject({
      barcode: z.string().trim().max(256).optional(),
      q: z.string().trim().max(256).optional(),
      branchId: f.optionalId(lang),
      limit: z.string().optional(),
      includeArchived: z.enum(["true", "false"]).optional(),
    }),
    headers: f.header(),
  });

export const scanBarcodeSchema = (lang) =>
  z.object({
    body: z.strictObject({
      barcode: f.scannedBarcode(lang),
      branchId: f.optionalId(lang),
    }),
    headers: f.header(),
  });

export const lookupByBarcodeParamSchema = (lang) =>
  z.object({
    params: z.strictObject({
      code: f.scannedBarcode(lang),
    }),
    query: z.strictObject({
      branchId: f.optionalId(lang),
    }),
    headers: f.header(),
  });

export const parseBarcodeSchema = (lang) =>
  z.object({
    body: z.strictObject({
      barcode: f.scannedBarcode(lang),
    }),
    headers: f.header(),
  });

export const searchBarcodeSchema = (lang) =>
  z.object({
    query: z.strictObject({
      q: z.string().trim().min(1).max(256),
      branchId: f.optionalId(lang),
      includeCatalog: z.enum(["true", "false"]).optional(),
      limit: z.coerce.number().int().min(1).max(20).optional(),
    }),
    headers: f.header(),
  });

export const medicineIdSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    headers: f.header(),
  });

export const createMedicineSchema = (lang) =>
  z.object({
    body: z.strictObject({
      brandName: z.string().trim().min(2).max(160),
      brandNameAr: f.optionalText(160),
      genericName: f.optionalText(160),
      alternativeNames: z.array(z.string().trim().min(1).max(160)).max(20).optional(),
      barcode: f.optionalScannedBarcode(lang),
      alternativeBarcodes: z.array(f.scannedBarcode(lang)).max(20).optional(),
      manufacturer: f.optionalText(140),
      activeIngredient: f.optionalText(200),
      concentration: f.optionalText(80),
      dosageForm: f.optionalText(80),
      packageSize: f.optionalText(80),
      unitOfMeasurement: f.optionalText(40),
      isStripBased: z.boolean().optional(),
      stripsPerPack: f.positiveInt(lang, { max: 100, name: "Strips per package" }).optional(),
      unitsPerStrip: z.union([f.positiveInt(lang, { max: 1000 }), z.null()]).optional(),
      packagingType: z.enum(Object.values(PackagingTypeEnum)).optional(),
      imageUrl: f.optionalText(500),
      registrationNumber: f.optionalText(80),
      registrationStatus: z
        .enum(Object.values(MedicineRegistrationStatusEnum))
        .optional(),
      dataSource: z.enum(Object.values(MedicineDataSourceEnum)).optional(),
      defaultPurchasePriceMinor: f.optionalMinor(lang, { min: 0 }),
      defaultSellingPriceMinor: f.optionalMinor(lang, { min: 0 }),
      defaultStripSellingPriceMinor: z
        .union([f.minor(lang, { min: 0 }), z.null()])
        .optional(),
      minStockThreshold: f.nonNegInt(lang, { max: 100000 }).optional(),
    }),
    headers: f.header(),
  });

export const updateMedicineSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      brandName: z.string().trim().min(2).max(160).optional(),
      brandNameAr: f.optionalText(160),
      genericName: f.optionalText(160),
      alternativeNames: z.array(z.string().trim().min(1).max(160)).max(20).optional(),
      barcode: f.optionalScannedBarcode(lang),
      manufacturer: f.optionalText(140),
      activeIngredient: f.optionalText(200),
      concentration: f.optionalText(80),
      dosageForm: f.optionalText(80),
      packageSize: f.optionalText(80),
      unitOfMeasurement: f.optionalText(40),
      isStripBased: z.boolean().optional(),
      stripsPerPack: f.positiveInt(lang, { max: 100, name: "Strips per package" }).optional(),
      unitsPerStrip: z.union([f.positiveInt(lang, { max: 1000 }), z.null()]).optional(),
      packagingType: z.enum(Object.values(PackagingTypeEnum)).optional(),
      imageUrl: f.optionalText(500),
      registrationNumber: f.optionalText(80),
      registrationStatus: z
        .enum(Object.values(MedicineRegistrationStatusEnum))
        .optional(),
      dataSource: z.enum(Object.values(MedicineDataSourceEnum)).optional(),
      defaultPurchasePriceMinor: f.optionalMinor(lang, { min: 0 }),
      defaultSellingPriceMinor: f.optionalMinor(lang, { min: 0 }),
      defaultStripSellingPriceMinor: z
        .union([f.minor(lang, { min: 0 }), z.null()])
        .optional(),
      minStockThreshold: f.nonNegInt(lang, { max: 100000 }).optional(),
    }),
    headers: f.header(),
  });

export const verifyMedicineSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      verificationStatus: z
        .enum(Object.values(MedicineVerificationStatusEnum))
        .default(MedicineVerificationStatusEnum.VERIFIED),
      registrationNumber: f.optionalText(80),
      registrationStatus: z
        .enum(Object.values(MedicineRegistrationStatusEnum))
        .optional(),
      dataSource: z.enum(Object.values(MedicineDataSourceEnum)).optional(),
    }),
    headers: f.header(),
  });

export const importCatalogSchema = () =>
  z.object({
    body: z.looseObject({
      dataSource: z
        .enum(Object.values(MedicineDataSourceEnum))
        .default(MedicineDataSourceEnum.IMPORTED_UNVERIFIED),
      dryRun: z.union([z.boolean(), z.literal("true"), z.literal("false")]).optional(),
      records: z.array(z.looseObject({})).max(2000).optional(),
    }),
    headers: f.header(),
  });

export const archiveMedicineSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({ status: z.enum(Object.values(MedicineStatusEnum)) }),
    headers: f.header(),
  });

export const addBarcodeSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      barcode: f.scannedBarcode(lang),
      format: z.enum(Object.values(BarcodeFormatEnum)).optional(),
      barcodeType: z.enum(Object.values(BarcodeTypeEnum)).optional(),
      packageUnit: f.optionalText(40),
      conversionFactor: f
        .positiveInt(lang, { max: 10000, name: "Conversion factor" })
        .optional(),
      source: z.enum(Object.values(BarcodeSourceEnum)).optional(),
      isVerified: z.boolean().optional(),
    }),
    headers: f.header(),
  });

export const updateBarcodeSchema = (lang) =>
  z.object({
    params: z.strictObject({
      id: f.mongoId(lang),
      barcodeId: f.mongoId(lang),
    }),
    body: z.strictObject({
      format: z.enum(Object.values(BarcodeFormatEnum)).optional(),
      barcodeType: z.enum(Object.values(BarcodeTypeEnum)).optional(),
      packageUnit: f.optionalText(40),
      conversionFactor: f
        .positiveInt(lang, { max: 10000, name: "Conversion factor" })
        .optional(),
      isVerified: z.boolean().optional(),
      isActive: z.boolean().optional(),
    }),
    headers: f.header(),
  });

export const deleteBarcodeSchema = (lang) =>
  z.object({
    params: z.strictObject({
      id: f.mongoId(lang),
      barcodeId: f.mongoId(lang),
    }),
    headers: f.header(),
  });
