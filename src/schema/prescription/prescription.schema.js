import { z } from "zod";
import { SaleUnitEnum } from "../../common/enum/index.js";
import { generalValidationFields as f } from "../../common/validation.js";

export const scanPrescriptionSchema = (lang) =>
  z.object({
    body: z.strictObject({
      branchId: f.mongoId(lang),
      idempotencyKey: f.optionalText(80),
    }),
    headers: f.header(),
  });

export const reviewPrescriptionSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z.strictObject({
      reviewedHeader: z
        .strictObject({
          patientName: f.optionalText(200).nullable(),
          doctorName: f.optionalText(200).nullable(),
          prescriptionDate: f.optionalText(40).nullable(),
          notes: f.optionalText(1000).nullable(),
        })
        .optional(),
      items: z
        .array(
          z.strictObject({
            lineId: z.string().trim().min(1).max(60),
            selectedMedicineId: f.optionalId(lang).nullable(),
            editedMedicineName: f.optionalText(160).nullable(),
            editedDosageInstructions: f.optionalText(300).nullable(),
            approvedQuantity: z.coerce.number().int().min(1).max(10000).nullable().optional(),
            approvedSaleUnit: z.enum(Object.values(SaleUnitEnum)).optional(),
            approvedForInvoice: z.boolean().optional(),
          }),
        )
        .max(50),
    }),
    headers: f.header(),
  });

export const confirmPrescriptionSchema = (lang) =>
  z.object({
    params: z.strictObject({ id: f.mongoId(lang) }),
    body: z
      .strictObject({
        items: z
          .array(
            z.strictObject({
              lineId: z.string().trim().min(1).max(60),
              selectedMedicineId: f.mongoId(lang),
              approvedQuantity: z.coerce.number().int().min(1).max(10000),
              approvedSaleUnit: z.enum(Object.values(SaleUnitEnum)).optional(),
              approvedForInvoice: z.literal(true),
            }),
          )
          .min(1, "Select at least one available medicine to transfer to POS")
          .max(50)
          .optional(),
      })
      .optional(),
    headers: f.header(),
  });
