import { GoogleGenAI, Type } from "@google/genai";

import {
  GEMINI_API_KEY,
  GEMINI_MODEL,
  NODE_ENV,
  OCR_PROVIDER,
} from "../../config.js";

// 1. Gemini Client

const ai = GEMINI_API_KEY ? new GoogleGenAI({ apiKey: GEMINI_API_KEY }) : null;

const FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL;

const MAX_ATTEMPTS = 3;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 2. Extraction Prompt

const EXTRACTION_PROMPT = `
You are a pharmaceutical distributor invoice OCR parser supporting Arabic and English invoices.

Extract the invoice into STRICT valid JSON matching this exact shape:

{
  "header": {
    "supplierName": {
      "value": "string|null",
      "confidence": 0.0
    },
    "supplierInvoiceNumber": {
      "value": "string|null",
      "confidence": 0.0
    },
    "invoiceDate": {
      "value": "YYYY-MM-DD|null",
      "confidence": 0.0
    },
    "statedTotalMajor": {
      "value": 0.0,
      "confidence": 0.0
    }
  },
  "items": [
    {
      "medicineName": {
        "value": "string",
        "confidence": 0.0
      },
      "quantity": {
        "value": 1,
        "confidence": 0.0
      },
      "bonusQuantity": {
        "value": 0,
        "confidence": 0.0
      },
      "unitPurchasePriceMajor": {
        "value": 0.0,
        "confidence": 0.0
      },
      "discountPercent": {
        "value": 0.0,
        "confidence": 0.0
      },
      "sellingPriceMajor": {
        "value": 0.0,
        "confidence": 0.0
      },
      "batchNumber": {
        "value": "string|null",
        "confidence": 0.0
      },
      "expiryDate": {
        "value": "YYYY-MM-DD|null",
        "confidence": 0.0
      }
    }
  ],
  "overallConfidence": 0.0,
  "warnings": []
}

IMPORTANT RULES:

1. Support Arabic and English invoice text.
2. Preserve medicine names accurately.
3. Do not invent missing invoice information.
4. Use null when a value cannot be identified.
5. Return numeric prices in major currency units (e.g. 45.50).
6. Return dates in YYYY-MM-DD format.
7. Confidence must be between 0 and 1.
8. Distinguish free bonus quantities from purchased quantities.
9. Extract each medicine as a separate item.
10. If a value is unclear, add a warning explaining the issue.
11. Do not calculate or guess missing prices.
12. Return JSON only.
`;

// 3. Gemini Response Schema

const confidenceField = () => ({
  type: Type.NUMBER,
  description: "Confidence between 0 and 1.",
});

const nullableStringField = () => ({
  type: Type.STRING,
  nullable: true,
});

const textConfidenceField = () => ({
  type: Type.OBJECT,
  properties: {
    value: nullableStringField(),
    confidence: confidenceField(),
  },
  required: ["value", "confidence"],
});

const numberConfidenceField = () => ({
  type: Type.OBJECT,
  properties: {
    value: {
      type: Type.NUMBER,
    },
    confidence: confidenceField(),
  },
  required: ["value", "confidence"],
});

const integerConfidenceField = () => ({
  type: Type.OBJECT,
  properties: {
    value: {
      type: Type.INTEGER,
    },
    confidence: confidenceField(),
  },
  required: ["value", "confidence"],
});

const INVOICE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,

  properties: {
    header: {
      type: Type.OBJECT,

      properties: {
        supplierName: textConfidenceField(),

        supplierInvoiceNumber: textConfidenceField(),

        invoiceDate: textConfidenceField(),

        statedTotalMajor: numberConfidenceField(),
      },

      required: [
        "supplierName",
        "supplierInvoiceNumber",
        "invoiceDate",
        "statedTotalMajor",
      ],
    },

    items: {
      type: Type.ARRAY,

      items: {
        type: Type.OBJECT,

        properties: {
          medicineName: {
            type: Type.OBJECT,
            properties: {
              value: {
                type: Type.STRING,
              },
              confidence: confidenceField(),
            },
            required: ["value", "confidence"],
          },

          quantity: integerConfidenceField(),

          bonusQuantity: integerConfidenceField(),

          unitPurchasePriceMajor: numberConfidenceField(),

          discountPercent: numberConfidenceField(),

          sellingPriceMajor: numberConfidenceField(),

          batchNumber: textConfidenceField(),

          expiryDate: textConfidenceField(),

          barcode: textConfidenceField(),

          activeIngredient: textConfidenceField(),

          strength: textConfidenceField(),

          dosageForm: textConfidenceField(),

          packageSize: textConfidenceField(),
        },

        required: [
          "medicineName",
          "quantity",
          "bonusQuantity",
          "unitPurchasePriceMajor",
          "discountPercent",
          "sellingPriceMajor",
          "batchNumber",
          "expiryDate",
        ],
      },
    },

    overallConfidence: {
      type: Type.NUMBER,
    },

    warnings: {
      type: Type.ARRAY,
      items: {
        type: Type.STRING,
      },
    },
  },

  required: ["header", "items", "overallConfidence", "warnings"],
};

// 4. Retry Helpers

const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);

const getErrorStatus = (error) => {
  const status =
    error?.status ?? error?.cause?.status ?? error?.response?.status;

  if (Number.isInteger(Number(status))) {
    return Number(status);
  }

  // Some SDK errors expose the status inside their message.
  const match = String(error?.message ?? "").match(/\b(429|500|502|503|504)\b/);

  return match ? Number(match[1]) : null;
};

const isRetryableError = (error) => {
  const status = getErrorStatus(error);

  if (status !== null) {
    return RETRYABLE_STATUS_CODES.has(status);
  }

  // Network-related errors.
  return (
    error instanceof TypeError ||
    error?.name === "TimeoutError" ||
    error?.name === "AbortError"
  );
};

const getRetryDelay = (attempt) => {
  const baseDelay = Math.min(1500 * 2 ** attempt, 12_000);

  const jitter = Math.random() * 500;

  return baseDelay + jitter;
};

const generateWithRetry = async (
  model,
  contents,
  responseSchema = INVOICE_RESPONSE_SCHEMA,
  tag = "Gemini OCR",
) => {
  let lastError;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    try {
      return await ai.models.generateContent({
        model,

        contents,

        config: {
          temperature: 0.1,

          responseMimeType: "application/json",

          responseSchema,
        },
      });
    } catch (error) {
      lastError = error;

      if (!isRetryableError(error)) {
        throw error;
      }

      if (attempt === MAX_ATTEMPTS - 1) {
        break;
      }

      const delay = getRetryDelay(attempt);

      console.warn(
        `[${tag}] Model ${model} failed. ` +
          `Attempt ${attempt + 1}/${MAX_ATTEMPTS}. ` +
          `Retrying in ${Math.round(delay)}ms.`,
      );

      await sleep(delay);
    }
  }

  const status = getErrorStatus(lastError) ?? 503;

  throw new Error(
    `${tag} provider unavailable after ${MAX_ATTEMPTS} attempts.`,
    {
      cause: {
        status,
        code: "OCR_PROVIDER_UNAVAILABLE",
        originalError: lastError?.message,
      },
    },
  );
};

/**
 * Reusable Gemini Vision JSON extraction helper shared by:
 * - Supplier Purchase Invoice OCR
 * - POS Medicine Package Image Identification (separate workflow & prompt)
 */
export const runGeminiStructuredVision = async ({
  buffer,
  mimeType,
  prompt,
  responseSchema,
  tag = "Gemini Vision",
}) => {
  if (!ai) {
    throw new Error("GEMINI_API_KEY is not configured.");
  }
  if (!GEMINI_MODEL) {
    throw new Error("GEMINI_MODEL is not configured.");
  }

  const contents = [
    {
      role: "user",
      parts: [
        {
          inlineData: {
            mimeType,
            data: buffer.toString("base64"),
          },
        },
        { text: prompt },
      ],
    },
  ];

  let response;
  let usedModel = GEMINI_MODEL;

  try {
    response = await generateWithRetry(GEMINI_MODEL, contents, responseSchema, tag);
  } catch (primaryError) {
    const canUseFallback =
      FALLBACK_MODEL &&
      FALLBACK_MODEL !== GEMINI_MODEL &&
      isRetryableError(primaryError);
    if (!canUseFallback) throw primaryError;

    console.warn(`[${tag}] Trying fallback model: ${FALLBACK_MODEL}`);
    response = await generateWithRetry(
      FALLBACK_MODEL,
      contents,
      responseSchema,
      tag,
    );
    usedModel = FALLBACK_MODEL;
  }

  return {
    provider: `gemini:${usedModel}`,
    parsed: parseGeminiResponse(response),
  };
};

export const isGeminiVisionConfigured = () =>
  OCR_PROVIDER === "gemini" && Boolean(GEMINI_API_KEY) && NODE_ENV !== "test";

// 5. Money Helpers

const toMinor = (major) => {
  const n = Number(major);

  if (!Number.isFinite(n) || n < 0) {
    return 0;
  }

  return Math.round(n * 100);
};

const toBps = (pct) => {
  const n = Number(pct);

  if (!Number.isFinite(n) || n < 0) {
    return 0;
  }

  return Math.min(10000, Math.round(n * 100));
};

const normalizeConfidence = (value, fallback = 0.5) => {
  const n = Number(value);

  if (!Number.isFinite(n)) {
    return fallback;
  }

  return Math.min(1, Math.max(0, n));
};

// 6. Normalize Extraction

const normalizeExtraction = (raw) => {
  const h = raw?.header ?? {};

  const items = Array.isArray(raw?.items) ? raw.items : [];

  const warnings = Array.isArray(raw?.warnings) ? [...raw.warnings] : [];

  // Missing invoice date should not silently become today's date.
  const invoiceDate = h.invoiceDate?.value ?? null;

  if (!invoiceDate) {
    warnings.push("Invoice date could not be identified.");
  }

  return {
    header: {
      supplierName: h.supplierName?.value ?? null,

      supplierNameConfidence: normalizeConfidence(h.supplierName?.confidence),

      supplierInvoiceNumber: h.supplierInvoiceNumber?.value ?? null,

      supplierInvoiceNumberConfidence: normalizeConfidence(
        h.supplierInvoiceNumber?.confidence,
      ),

      invoiceDate,

      invoiceDateConfidence: normalizeConfidence(h.invoiceDate?.confidence),

      statedTotalMinor: toMinor(h.statedTotalMajor?.value ?? 0),

      statedTotalConfidence: normalizeConfidence(
        h.statedTotalMajor?.confidence,
      ),
    },

    items: items.map((it, index) => {
      const medicineName = String(it.medicineName?.value ?? "").trim();

      if (!medicineName) {
        warnings.push(`Medicine name is missing for item ${index + 1}.`);
      }

      return {
        extractedName: medicineName,

        nameConfidence: normalizeConfidence(it.medicineName?.confidence),

        quantity: Math.max(1, Math.round(Number(it.quantity?.value ?? 1) || 1)),

        quantityConfidence: normalizeConfidence(it.quantity?.confidence),

        bonusQuantity: Math.max(
          0,
          Math.round(Number(it.bonusQuantity?.value ?? 0) || 0),
        ),

        unitPurchasePriceMinor: toMinor(it.unitPurchasePriceMajor?.value ?? 0),

        priceConfidence: normalizeConfidence(
          it.unitPurchasePriceMajor?.confidence,
        ),

        discountType: "percent",

        discountValue: toBps(it.discountPercent?.value ?? 0),

        sellingPriceMinor: toMinor(it.sellingPriceMajor?.value ?? 0),

      batchNumber: it.batchNumber?.value ? String(it.batchNumber.value) : "",

      batchConfidence: normalizeConfidence(it.batchNumber?.confidence, 0.4),

      expiryDate: it.expiryDate?.value ?? null,

      expiryConfidence: normalizeConfidence(it.expiryDate?.confidence, 0.4),

      barcode: it.barcode?.value ? String(it.barcode.value).trim() : null,
      activeIngredient: it.activeIngredient?.value
        ? String(it.activeIngredient.value).trim()
        : null,
      strength: it.strength?.value ? String(it.strength.value).trim() : null,
      dosageForm: it.dosageForm?.value
        ? String(it.dosageForm.value).trim()
        : null,
      packageSize: it.packageSize?.value
        ? String(it.packageSize.value).trim()
        : null,
    };
    }),

    overallConfidence: normalizeConfidence(raw?.overallConfidence, 0.7),

    warnings,
  };
};

// 7. Parse Gemini Response

const parseGeminiResponse = (response) => {
  const candidate = response?.candidates?.[0];

  if (!candidate) {
    const reason =
      response?.promptFeedback?.blockReason ??
      "No candidate returned by Gemini.";

    throw new Error(`Gemini OCR returned no result: ${reason}`);
  }

  if (candidate.finishReason === "SAFETY") {
    throw new Error("Gemini blocked the invoice due to safety filtering.");
  }

  const responseText = response.text?.trim();

  if (!responseText) {
    throw new Error("Gemini returned an empty OCR response.");
  }

  try {
    return JSON.parse(responseText);
  } catch {
    throw new Error("Gemini returned invalid JSON for invoice extraction.");
  }
};

// 8. Run Gemini Vision

const runGeminiVision = async ({ buffer, mimeType }) => {
  if (!ai) {
    throw new Error("GEMINI_API_KEY is not configured.");
  }

  if (!GEMINI_MODEL) {
    throw new Error("GEMINI_MODEL is not configured.");
  }

  const contents = [
    {
      role: "user",

      parts: [
        {
          inlineData: {
            mimeType,
            data: buffer.toString("base64"),
          },
        },

        {
          text: EXTRACTION_PROMPT,
        },
      ],
    },
  ];

  let response;
  let usedModel = GEMINI_MODEL;
  const startedAt = Date.now();

  try {
    console.info(`[Gemini OCR] Starting extraction with ${GEMINI_MODEL}`);

    response = await generateWithRetry(GEMINI_MODEL, contents);
  } catch (primaryError) {
    const canUseFallback =
      FALLBACK_MODEL &&
      FALLBACK_MODEL !== GEMINI_MODEL &&
      isRetryableError(primaryError);

    if (!canUseFallback) {
      console.error(
        JSON.stringify({
          level: "error",
          event: "ai_vision_failed",
          operation: "purchase_ocr",
          model: usedModel,
          durationMs: Date.now() - startedAt,
          errorName: primaryError?.name || "Error",
          timestamp: new Date().toISOString(),
        }),
      );
      throw primaryError;
    }

    console.warn(
      `[Gemini OCR] Primary model unavailable. ` +
        `Trying fallback model: ${FALLBACK_MODEL}`,
    );

    response = await generateWithRetry(FALLBACK_MODEL, contents);

    usedModel = FALLBACK_MODEL;
  }

  const parsed = parseGeminiResponse(response);

  console.info(
    JSON.stringify({
      level: "info",
      event: "ai_vision_completed",
      operation: "purchase_ocr",
      model: usedModel,
      durationMs: Date.now() - startedAt,
      itemCount: Array.isArray(parsed?.items) ? parsed.items.length : 0,
      timestamp: new Date().toISOString(),
    }),
  );

  return {
    provider: `gemini:${usedModel}`,

    raw: parsed,

    ...normalizeExtraction(parsed),
  };
};

// 9. Development / Test Fallback Extractor

const runFallbackExtractor = async ({ originalName }) => {
  const today = new Date().toISOString().slice(0, 10);

  const nextYear = new Date(Date.now() + 365 * 86_400_000)
    .toISOString()
    .slice(0, 10);

  const sample = {
    header: {
      supplierName: {
        value: "Pharma Distributor",
        confidence: 0.62,
      },

      supplierInvoiceNumber: {
        value: `INV-${String(Date.now()).slice(-6)}`,
        confidence: 0.78,
      },

      invoiceDate: {
        value: today,
        confidence: 0.85,
      },

      statedTotalMajor: {
        value: 450.0,
        confidence: 0.8,
      },
    },

    items: [
      {
        medicineName: {
          value: originalName?.replace(/\.[^.]+$/, "") || "Panadol Extra 500mg",
          confidence: 0.65,
        },

        quantity: {
          value: 10,
          confidence: 0.9,
        },

        bonusQuantity: {
          value: 1,
          confidence: 0.7,
        },

        unitPurchasePriceMajor: {
          value: 50.0,
          confidence: 0.82,
        },

        discountPercent: {
          value: 10,
          confidence: 0.75,
        },

        sellingPriceMajor: {
          value: 65.0,
          confidence: 0.85,
        },

        batchNumber: {
          value: "B2026-01",
          confidence: 0.55,
        },

        expiryDate: {
          value: nextYear,
          confidence: 0.6,
        },
      },
    ],

    overallConfidence: 0.72,

    warnings: [
      GEMINI_API_KEY
        ? "Development fallback OCR mode used."
        : "GEMINI_API_KEY is not configured. Template extraction returned for manual review.",
    ],
  };

  return {
    provider: NODE_ENV === "test" ? "test-ocr" : "fallback-review",

    raw: sample,

    ...normalizeExtraction(sample),
  };
};

// 10. Public OCR Function

export const extractInvoiceWithOcr = async ({
  buffer,
  mimeType,
  originalName,
}) => {
  if (OCR_PROVIDER !== "gemini") {
    if (NODE_ENV === "production") {
      throw new Error(
        `Unsupported OCR provider in production: ${OCR_PROVIDER}`,
      );
    }

    return runFallbackExtractor({ originalName });
  }

  if (NODE_ENV === "test") {
    return runFallbackExtractor({ originalName });
  }

  if (!GEMINI_API_KEY) {
    if (NODE_ENV === "production") {
      throw new Error("GEMINI_API_KEY is required in production.");
    }

    return runFallbackExtractor({ originalName });
  }

  return runGeminiVision({
    buffer,
    mimeType,
  });
};
