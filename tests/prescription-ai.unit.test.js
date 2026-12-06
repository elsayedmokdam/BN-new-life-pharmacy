import { describe, it } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import request from "supertest";
import { createApp } from "../src/app.js";
import {
  ActivityActionEnum,
  PrescriptionItemStatusEnum,
  PrescriptionScanStatusEnum,
} from "../src/common/enum/index.js";
import {
  ActivityLogModel,
  FileModel,
  MedicineModel,
  PharmacyModel,
  PharmacyStockModel,
  PrescriptionScanModel,
  StockBatchModel,
  SubscriptionModel,
  TenantMedicineSettingModel,
} from "../src/DB/models/index.js";
import {
  classifyPrescriptionLineMatch,
  normalizeStrengthToken,
} from "../src/modules/prescription/prescription.matcher.js";
import { normalizePrescriptionExtraction } from "../src/modules/prescription/prescription.prompt.js";
import {
  assertPrescriptionQuotaAvailable,
  chargePrescriptionQuotaOnce,
  purgeExpiredPrescriptionImages,
} from "../src/modules/prescription/prescription.service.js";
import {
  confirmPrescriptionSchema,
  reviewPrescriptionSchema,
} from "../src/schema/prescription/prescription.schema.js";

describe("Phase 2D — AI Prescription Scanner, Matching, Quota & Privacy", () => {
  it("1. normalizes extracted prescription JSON without inventing missing fields", () => {
    const out = normalizePrescriptionExtraction({
      header: {
        patientName: { value: "Ahmed Ali", confidence: 0.9 },
        doctorName: { value: null, confidence: 0 },
        prescriptionDate: { value: "2026-12-06", confidence: 0.85 },
        notes: { value: null, confidence: 0 },
      },
      items: [
        {
          originalText: "Augmentin 1g tab",
          recognizedName: "Augmentin",
          activeIngredient: "Amoxicillin",
          strength: "1g",
          dosageForm: "Tablet",
          quantity: null,
          dosageInstructions: null,
          frequency: "q12h",
          duration: "7d",
          additionalInstructions: null,
          confidence: 0.88,
        },
      ],
      overallConfidence: 0.86,
      warnings: [],
    });

    assert.equal(out.header.patientName.value, "Ahmed Ali");
    assert.equal(out.header.doctorName.value, null);
    assert.equal(out.items.length, 1);
    assert.equal(out.items[0].quantity, null);
    assert.deepEqual(out.items[0].missingFields, [
      "quantity",
      "dosageInstructions",
    ]);
  });

  it("2. classifies Available, Out of Stock, Not Found, Needs Review (mismatch, ambiguity, low confidence) without silent substitution", () => {
    assert.equal(normalizeStrengthToken("1g"), "1000mg");
    assert.equal(normalizeStrengthToken("500 مجم"), "500mg");

    const catalog = [
      {
        _id: "m1",
        brandName: "Augmentin",
        brandNameAr: "أوجمنتين",
        activeIngredient: "Amoxicillin / Clavulanic Acid",
        concentration: "1000mg",
        dosageForm: "Tablet",
        defaultSellingPriceMinor: 12000,
      },
      {
        _id: "m2",
        brandName: "Augmentin",
        brandNameAr: "أوجمنتين",
        activeIngredient: "Amoxicillin / Clavulanic Acid",
        concentration: "625mg",
        dosageForm: "Tablet",
        defaultSellingPriceMinor: 9000,
      },
      {
        _id: "m3",
        brandName: "Voltaren",
        brandNameAr: "فولتارين",
        activeIngredient: "Diclofenac",
        concentration: "1%",
        dosageForm: "Cream",
        defaultSellingPriceMinor: 5000,
      },
    ];
    const sellable = new Map([
      ["m1", 15],
      ["m2", 0],
      ["m3", 8],
    ]);

    // A. Clear Available match (1g == 1000mg, Tablet == Tablet, conf=0.92, stock=15)
    const avail = classifyPrescriptionLineMatch({
      aiItem: {
        originalText: "Augmentin 1g tab",
        recognizedName: "Augmentin",
        activeIngredient: "Amoxicillin",
        strength: "1g",
        dosageForm: "Tablet",
        confidence: 0.92,
      },
      catalogMedicines: catalog,
      sellableQtyByMedId: sellable,
    });
    assert.equal(avail.matchStatus, PrescriptionItemStatusEnum.AVAILABLE);
    assert.equal(avail.selectedMedicineId, "m1");
    assert.equal(avail.mismatchWarnings.length, 0);

    // B. Clear match but Out of Stock (625mg stock=0)
    const oos = classifyPrescriptionLineMatch({
      aiItem: {
        originalText: "Augmentin 625mg tab",
        recognizedName: "Augmentin",
        activeIngredient: "Amoxicillin",
        strength: "625mg",
        dosageForm: "Tablet",
        confidence: 0.92,
      },
      catalogMedicines: catalog,
      sellableQtyByMedId: sellable,
    });
    assert.equal(oos.matchStatus, PrescriptionItemStatusEnum.OUT_OF_STOCK);
    assert.equal(oos.selectedMedicineId, "m2");

    // C. Dosage form mismatch (prescribed Ointment vs catalog Cream) -> MUST flag needs_review & NEVER auto-select!
    const mismatch = classifyPrescriptionLineMatch({
      aiItem: {
        originalText: "Voltaren Ointment",
        recognizedName: "Voltaren",
        strength: "1%",
        dosageForm: "Ointment",
        confidence: 0.9,
      },
      catalogMedicines: catalog,
      sellableQtyByMedId: sellable,
    });
    assert.equal(mismatch.matchStatus, PrescriptionItemStatusEnum.NEEDS_REVIEW);
    assert.equal(mismatch.selectedMedicineId, null);
    assert.ok(mismatch.mismatchWarnings.includes("dosage_form_mismatch"));

    // D. Low AI confidence -> MUST flag needs_review & NEVER auto-select!
    const lowConf = classifyPrescriptionLineMatch({
      aiItem: {
        originalText: "Aug... 1g",
        recognizedName: "Augmentin",
        strength: "1g",
        dosageForm: "Tablet",
        confidence: 0.52,
      },
      catalogMedicines: catalog,
      sellableQtyByMedId: sellable,
    });
    assert.equal(lowConf.matchStatus, PrescriptionItemStatusEnum.NEEDS_REVIEW);
    assert.equal(lowConf.selectedMedicineId, null);
    assert.ok(lowConf.mismatchWarnings.includes("low_ai_confidence"));

    // E. Unknown medicine -> Not Found
    const notFound = classifyPrescriptionLineMatch({
      aiItem: {
        originalText: "CompletelyUnknownDrugXYZ",
        recognizedName: "CompletelyUnknownDrugXYZ",
        confidence: 0.9,
      },
      catalogMedicines: catalog,
      sellableQtyByMedId: sellable,
    });
    assert.equal(notFound.matchStatus, PrescriptionItemStatusEnum.NOT_FOUND);
    assert.equal(notFound.candidates.length, 0);
  });

  it("3. enforces shared 150/month tenant quota and charges each successful scan AT MOST once (zero retry double-charge)", async (t) => {
    const ownerId = new mongoose.Types.ObjectId();
    const scanId = new mongoose.Types.ObjectId();
    const periodKey = new Date().toISOString().slice(0, 7);

    let savedSub = {
      ownerId,
      quotaPeriodKey: periodKey,
      prescriptionAiUsedThisMonth: 149,
      planSnapshot: { monthlyPrescriptionAiQuota: 150 },
      save: async () => savedSub,
    };

    t.mock.method(SubscriptionModel, "findOne", () => ({
      sort: async () => savedSub,
    }));

    // 149 < 150 -> allowed
    await assert.doesNotReject(() => assertPrescriptionQuotaAvailable(ownerId));

    // Charge once on success (simulating atomic quotaCharged claim)
    let charged = false;
    t.mock.method(PrescriptionScanModel, "findOneAndUpdate", async () => {
      if (charged) return null; // second attempt sees quotaCharged: true!
      charged = true;
      return { _id: scanId, quotaCharged: true };
    });

    await chargePrescriptionQuotaOnce(ownerId, scanId);
    assert.equal(savedSub.prescriptionAiUsedThisMonth, 150);

    // Retry charge on same scanId -> MUST NOT increment again!
    await chargePrescriptionQuotaOnce(ownerId, scanId);
    assert.equal(savedSub.prescriptionAiUsedThisMonth, 150);

    // Now at 150/150 -> next scan blocked with 403 PRESCRIPTION_QUOTA_EXCEEDED
    await assert.rejects(
      () => assertPrescriptionQuotaAvailable(ownerId),
      (err) =>
        err.cause?.status === 403 &&
        err.cause?.issues?.code === "PRESCRIPTION_QUOTA_EXCEEDED",
    );
  });

  it("4. 30-day retention purge clears prescription fileId and sensitive identifying data while logging anonymized audit event", async (t) => {
    const scanId = new mongoose.Types.ObjectId();
    const fileId = new mongoose.Types.ObjectId();
    const ownerId = new mongoose.Types.ObjectId();
    const branchId = new mongoose.Types.ObjectId();

    let scanUpdate = null;
    let fileDeleted = false;
    let auditEntry = null;

    t.mock.method(PrescriptionScanModel, "find", () => ({
      select: () => ({
        limit: () => ({
          lean: async () => [{ _id: scanId, ownerId, branchId, fileId }],
        }),
      }),
    }));
    t.mock.method(FileModel, "findById", () => ({
      lean: async () => ({ _id: fileId, subDir: "prescriptions", storedName: "missing.jpg" }),
    }));
    t.mock.method(FileModel, "deleteOne", async () => {
      fileDeleted = true;
      return { deletedCount: 1 };
    });
    t.mock.method(PrescriptionScanModel, "updateOne", async (filter, update) => {
      scanUpdate = { filter, update };
      return { modifiedCount: 1 };
    });
    t.mock.method(ActivityLogModel, "create", async (docs) => {
      auditEntry = Array.isArray(docs) ? docs[0] : docs;
      return docs;
    });

    const result = await purgeExpiredPrescriptionImages(new Date());
    assert.equal(result.purged, 1);
    assert.equal(fileDeleted, true);
    assert.equal(scanUpdate.update.$set.fileId, null);
    assert.equal(scanUpdate.update.$set["extractedHeader.patientName.value"], null);
    assert.equal(scanUpdate.update.$set["extractedHeader.doctorName.value"], null);
    assert.equal(scanUpdate.update.$set["reviewedHeader.patientName"], null);
    assert.equal(scanUpdate.update.$set["reviewedHeader.doctorName"], null);
    assert.equal(auditEntry.action, ActivityActionEnum.PRESCRIPTION_IMAGE_PURGED);
  });

  it("5. validates review/confirm schemas and enforces authentication on all /prescriptions routes", async () => {
    assert.equal(
      reviewPrescriptionSchema("en").safeParse({
        headers: {},
        params: { id: "507f1f77bcf86cd799439011" },
        body: {
          items: [
            {
              lineId: "rx-1",
              selectedMedicineId: "507f1f77bcf86cd799439022",
              approvedQuantity: 2,
              approvedSaleUnit: "pack",
              approvedForInvoice: true,
            },
          ],
        },
      }).success,
      true,
    );

    // confirmPrescriptionSchema requires approvedForInvoice: true on explicit items
    assert.equal(
      confirmPrescriptionSchema("en").safeParse({
        headers: {},
        params: { id: "507f1f77bcf86cd799439011" },
        body: {
          items: [
            {
              lineId: "rx-1",
              selectedMedicineId: "507f1f77bcf86cd799439022",
              approvedQuantity: 1,
              approvedForInvoice: false,
            },
          ],
        },
      }).success,
      false,
    );

    const app = createApp();
    for (const [method, path] of [
      ["post", "/prescriptions/scan"],
      ["get", "/prescriptions/507f1f77bcf86cd799439011"],
      ["patch", "/prescriptions/507f1f77bcf86cd799439011/review"],
      ["post", "/prescriptions/507f1f77bcf86cd799439011/confirm"],
    ]) {
      const res = await request(app)[method](path);
      assert.equal(res.status, 401, `${method.toUpperCase()} ${path} must return 401`);
    }
  });
});
