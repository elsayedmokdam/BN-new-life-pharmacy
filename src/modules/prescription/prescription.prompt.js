import { Type } from "@google/genai";

export const PRESCRIPTION_EXTRACTION_PROMPT = `
You are a clinical pharmacy prescription transcription assistant supporting Arabic, English, and handwritten Egyptian/regional medical prescriptions (روشتة طبية).

CRITICAL SAFETY RULES:
1. You are a transcription assistant ONLY — NEVER invent, guess, or fabricate missing medicine names, strengths, quantities, dosage instructions, patient names, or doctor names.
2. If any field is illegible, blurry, cut off, or absent, return null for that field.
3. Preserve "originalText" EXACTLY as written on the prescription (including Arabic/English handwriting or abbreviations).
4. Extract each prescribed medicine as a separate item.
5. Set item confidence strictly between 0.0 and 1.0:
   - >= 0.85 only when handwriting/print is crystal clear.
   - <= 0.65 whenever handwriting is messy, ambiguous, or partially unreadable.
6. If the image is blurry, rotated, low-resolution, cropped, or does not look like a medical prescription, set overallConfidence <= 0.35 and add a clear explanation in "warnings".
7. Return STRICT valid JSON matching the schema only.
`;

const nullableString = () => ({ type: Type.STRING, nullable: true });
const nullableInteger = () => ({ type: Type.INTEGER, nullable: true });
const confidenceNum = () => ({ type: Type.NUMBER });

const confidenceTextSchema = () => ({
  type: Type.OBJECT,
  properties: {
    value: nullableString(),
    confidence: confidenceNum(),
  },
  required: ["value", "confidence"],
});

export const PRESCRIPTION_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    header: {
      type: Type.OBJECT,
      properties: {
        patientName: confidenceTextSchema(),
        doctorName: confidenceTextSchema(),
        prescriptionDate: confidenceTextSchema(),
        notes: confidenceTextSchema(),
      },
      required: ["patientName", "doctorName", "prescriptionDate", "notes"],
    },
    items: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          originalText: { type: Type.STRING },
          recognizedName: nullableString(),
          activeIngredient: nullableString(),
          strength: nullableString(),
          dosageForm: nullableString(),
          quantity: nullableInteger(),
          dosageInstructions: nullableString(),
          frequency: nullableString(),
          duration: nullableString(),
          additionalInstructions: nullableString(),
          confidence: confidenceNum(),
        },
        required: [
          "originalText",
          "recognizedName",
          "activeIngredient",
          "strength",
          "dosageForm",
          "quantity",
          "dosageInstructions",
          "frequency",
          "duration",
          "additionalInstructions",
          "confidence",
        ],
      },
    },
    overallConfidence: confidenceNum(),
    warnings: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: ["header", "items", "overallConfidence", "warnings"],
};

const clampConf = (val, fallback = 0.5) => {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Number(Math.min(1, Math.max(0, n)).toFixed(2));
};

const cleanStr = (val, maxLen = 250) => {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  return s ? s.slice(0, maxLen) : null;
};

const TRACKED_MISSING_FIELDS = [
  "recognizedName",
  "strength",
  "dosageForm",
  "quantity",
  "dosageInstructions",
];

/** Normalizes raw AI prescription JSON while explicitly recording every missing field. */
export const normalizePrescriptionExtraction = (raw) => {
  const h = raw?.header ?? {};
  const rawItems = Array.isArray(raw?.items) ? raw.items : [];
  const warnings = Array.isArray(raw?.warnings)
    ? raw.warnings.map((w) => String(w).trim()).filter(Boolean)
    : [];

  const header = {
    patientName: {
      value: cleanStr(h.patientName?.value, 200),
      confidence: clampConf(h.patientName?.confidence, 0),
    },
    doctorName: {
      value: cleanStr(h.doctorName?.value, 200),
      confidence: clampConf(h.doctorName?.confidence, 0),
    },
    prescriptionDate: {
      value: cleanStr(h.prescriptionDate?.value, 40),
      confidence: clampConf(h.prescriptionDate?.confidence, 0),
    },
    notes: {
      value: cleanStr(h.notes?.value, 1000),
      confidence: clampConf(h.notes?.confidence, 0),
    },
  };

  const items = rawItems.map((it, idx) => {
    const qtyNum = Number(it?.quantity);
    const quantity =
      Number.isFinite(qtyNum) && qtyNum >= 1 ? Math.round(qtyNum) : null;

    const normalized = {
      lineId: `rx-${idx + 1}`,
      originalText: cleanStr(it?.originalText, 300) ?? "",
      recognizedName: cleanStr(it?.recognizedName, 160),
      activeIngredient: cleanStr(it?.activeIngredient, 200),
      strength: cleanStr(it?.strength, 80),
      dosageForm: cleanStr(it?.dosageForm, 80),
      quantity,
      dosageInstructions: cleanStr(it?.dosageInstructions, 250),
      frequency: cleanStr(it?.frequency, 120),
      duration: cleanStr(it?.duration, 120),
      additionalInstructions: cleanStr(it?.additionalInstructions, 300),
      confidence: clampConf(it?.confidence, 0.4),
    };

    const missingFields = TRACKED_MISSING_FIELDS.filter(
      (f) => normalized[f] === null || normalized[f] === "",
    );

    return {
      ...normalized,
      missingFields,
    };
  });

  if (!items.length) {
    warnings.push(
      "No medicines could be confidently extracted from the prescription image.",
    );
  }

  return {
    header,
    items,
    overallConfidence: clampConf(raw?.overallConfidence, items.length ? 0.6 : 0.2),
    warnings: [...new Set(warnings)],
  };
};
