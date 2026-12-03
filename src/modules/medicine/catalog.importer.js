/**
 * Egyptian Medicine Master Catalog Bulk Importer (CSV, Excel .xlsx, JSON).
 *
 * Guarantees:
 * - Preserves provenance (`dataSource`, `verificationStatus`, `importedAt`, `sourceRecordId`).
 * - NEVER overwrites verified local or official EDA records with unverified imported data.
 * - Normalizes barcodes through `parseScannedBarcode` and validates every row before persistence.
 */
import ExcelJS from "exceljs";
import {
  MedicineDataSourceEnum,
  MedicineRegistrationStatusEnum,
  MedicineVerificationStatusEnum,
} from "../../common/enum/index.js";
import { parseScannedBarcode } from "./barcode.parser.js";

const VALID_REG_STATUSES = new Set(Object.values(MedicineRegistrationStatusEnum));

const HEADER_ALIASES = {
  brandname: "brandName",
  englishname: "brandName",
  name: "brandName",
  tradename: "brandName",
  brandnamear: "brandNameAr",
  arabicname: "brandNameAr",
  namear: "brandNameAr",
  genericname: "genericName",
  scientificname: "genericName",
  activeingredient: "activeIngredient",
  ingredient: "activeIngredient",
  concentration: "concentration",
  strength: "concentration",
  dosageform: "dosageForm",
  form: "dosageForm",
  manufacturer: "manufacturer",
  company: "manufacturer",
  packagesize: "packageSize",
  packsize: "packageSize",
  unitofmeasurement: "unitOfMeasurement",
  packageunit: "unitOfMeasurement",
  unit: "unitOfMeasurement",
  barcode: "barcode",
  gtin: "barcode",
  ean: "barcode",
  alternativenames: "alternativeNames",
  aliases: "alternativeNames",
  imageurl: "imageUrl",
  registrationnumber: "registrationNumber",
  regno: "registrationNumber",
  edaregistration: "registrationNumber",
  registrationstatus: "registrationStatus",
  regstatus: "registrationStatus",
  sourcerecordid: "sourceRecordId",
  externalid: "sourceRecordId",
  defaultpurchasepriceminor: "defaultPurchasePriceMinor",
  defaultsellingpriceminor: "defaultSellingPriceMinor",
  purchaseprice: "purchasePriceMajor",
  sellingprice: "sellingPriceMajor",
  price: "sellingPriceMajor",
};

const normalizeHeaderKey = (raw) =>
  String(raw ?? "")
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/** RFC-4180 compliant CSV parser supporting UTF-8 Arabic text and quoted commas/newlines. */
export const parseCsvRows = (csvText) => {
  const text = String(csvText ?? "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell !== "")) rows.push(row);
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => HEADER_ALIASES[normalizeHeaderKey(h)] ?? h);
  return rows.slice(1).map((cells) => {
    const obj = {};
    headers.forEach((h, idx) => {
      if (h && cells[idx] !== undefined && cells[idx] !== "") {
        obj[h] = cells[idx];
      }
    });
    return obj;
  });
};

export const parseXlsxRows = async (buffer) => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  if (!ws || ws.rowCount < 2) return [];

  const headerRow = ws.getRow(1);
  const headers = [];
  headerRow.eachCell((cell, colNum) => {
    const raw = cell.text ?? String(cell.value ?? "");
    headers[colNum] = HEADER_ALIASES[normalizeHeaderKey(raw)] ?? raw.trim();
  });

  const out = [];
  for (let r = 2; r <= ws.rowCount; r += 1) {
    const row = ws.getRow(r);
    const obj = {};
    let hasAny = false;
    row.eachCell((cell, colNum) => {
      const key = headers[colNum];
      if (!key) return;
      const val =
        typeof cell.value === "object" && cell.value !== null && "text" in cell.value
          ? String(cell.value.text).trim()
          : String(cell.value ?? "").trim();
      if (val !== "") {
        obj[key] = val;
        hasAny = true;
      }
    });
    if (hasAny) out.push(obj);
  }
  return out;
};

export const parseCatalogImportBuffer = async ({ buffer, fileName = "", mimeType = "" }) => {
  const lower = fileName.toLowerCase();
  if (
    lower.endsWith(".xlsx") ||
    mimeType ===
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  ) {
    return parseXlsxRows(buffer);
  }
  const text = buffer.toString("utf8").replace(/^\uFEFF/, "").trim();
  if (lower.endsWith(".json") || mimeType === "application/json" || text.startsWith("[") || text.startsWith("{")) {
    const parsed = JSON.parse(text);
    const arr = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.records)
        ? parsed.records
        : Array.isArray(parsed?.medicines)
          ? parsed.medicines
          : [];
    return arr.map((item) => {
      const normalized = {};
      for (const [k, v] of Object.entries(item ?? {})) {
        const mapped = HEADER_ALIASES[normalizeHeaderKey(k)] ?? k;
        normalized[mapped] = v;
      }
      return normalized;
    });
  }
  return parseCsvRows(text);
};

const toMinorSafe = (minorVal, majorVal) => {
  if (minorVal !== undefined && minorVal !== null && minorVal !== "") {
    const n = Math.round(Number(minorVal));
    if (Number.isFinite(n) && n >= 0) return n;
  }
  if (majorVal !== undefined && majorVal !== null && majorVal !== "") {
    const n = Number(majorVal);
    if (Number.isFinite(n) && n >= 0) return Math.round(n * 100);
  }
  return 0;
};

/**
 * Validates and normalizes a raw import row.
 * Returns `{ valid: true, record }` or `{ valid: false, error, rowIndex }`.
 */
export const normalizeImportRow = (rawRow, rowIndex, { dataSource }) => {
  const brandName = String(rawRow.brandName ?? "").trim();
  const brandNameAr = String(rawRow.brandNameAr ?? "").trim() || undefined;
  const resolvedBrand = brandName || brandNameAr || "";
  if (resolvedBrand.length < 2 || resolvedBrand.length > 160) {
    return {
      valid: false,
      rowIndex,
      error: "brandName (or brandNameAr) must be between 2 and 160 characters",
    };
  }

  let normalizedBarcode;
  if (rawRow.barcode) {
    const parsed = parseScannedBarcode(String(rawRow.barcode));
    if (!parsed.barcode || parsed.barcode.length < 3 || parsed.barcode.length > 64) {
      return {
        valid: false,
        rowIndex,
        error: `Invalid barcode "${rawRow.barcode}"`,
      };
    }
    normalizedBarcode = parsed.barcode;
  }

  const altNamesRaw = rawRow.alternativeNames;
  const alternativeNames = Array.isArray(altNamesRaw)
    ? altNamesRaw.map((x) => String(x).trim()).filter(Boolean).slice(0, 20)
    : typeof altNamesRaw === "string" && altNamesRaw.trim()
      ? altNamesRaw
          .split(/[;|]/)
          .map((x) => x.trim())
          .filter(Boolean)
          .slice(0, 20)
      : [];

  const regStatusRaw = String(rawRow.registrationStatus ?? "").trim().toLowerCase();
  const registrationStatus = VALID_REG_STATUSES.has(regStatusRaw)
    ? regStatusRaw
    : MedicineRegistrationStatusEnum.UNKNOWN;

  const isOfficial = dataSource === MedicineDataSourceEnum.EDA_OFFICIAL;
  const verificationStatus = isOfficial
    ? MedicineVerificationStatusEnum.VERIFIED
    : MedicineVerificationStatusEnum.UNVERIFIED;

  return {
    valid: true,
    rowIndex,
    record: {
      brandName: resolvedBrand,
      brandNameAr: brandNameAr ?? undefined,
      genericName: String(rawRow.genericName ?? "").trim().slice(0, 160) || undefined,
      alternativeNames,
      barcode: normalizedBarcode,
      activeIngredient:
        String(rawRow.activeIngredient ?? "").trim().slice(0, 200) || undefined,
      concentration:
        String(rawRow.concentration ?? "").trim().slice(0, 80) || undefined,
      dosageForm:
        String(rawRow.dosageForm ?? "").trim().slice(0, 80) || undefined,
      manufacturer:
        String(rawRow.manufacturer ?? "").trim().slice(0, 140) || undefined,
      packageSize:
        String(rawRow.packageSize ?? "").trim().slice(0, 80) || undefined,
      unitOfMeasurement:
        String(rawRow.unitOfMeasurement ?? "").trim().slice(0, 40) || "box",
      imageUrl: String(rawRow.imageUrl ?? "").trim().slice(0, 500) || undefined,
      registrationNumber:
        String(rawRow.registrationNumber ?? "").trim().slice(0, 80) || undefined,
      registrationStatus,
      sourceRecordId:
        String(rawRow.sourceRecordId ?? "").trim().slice(0, 120) || undefined,
      defaultPurchasePriceMinor: toMinorSafe(
        rawRow.defaultPurchasePriceMinor,
        rawRow.purchasePriceMajor,
      ),
      defaultSellingPriceMinor: toMinorSafe(
        rawRow.defaultSellingPriceMinor,
        rawRow.sellingPriceMajor,
      ),
      dataSource,
      verificationStatus,
    },
  };
};

/**
 * Safety guard: NEVER allow unverified imported data to overwrite an already-verified record.
 */
export const canOverwriteExistingMedicine = (existingMed, incomingDataSource) => {
  if (!existingMed) return true;
  const existingVerified =
    existingMed.verificationStatus === MedicineVerificationStatusEnum.VERIFIED ||
    existingMed.dataSource === MedicineDataSourceEnum.EDA_OFFICIAL ||
    existingMed.dataSource === MedicineDataSourceEnum.VERIFIED_LOCAL;
  if (!existingVerified) return true;
  return incomingDataSource === MedicineDataSourceEnum.EDA_OFFICIAL;
};
