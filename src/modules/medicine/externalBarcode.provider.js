/**
 * Optional, replaceable External Medicine/Product Barcode Lookup Adapter.
 *
 * Design guarantees:
 * - Disabled by default (`EXTERNAL_BARCODE_PROVIDER=none`) — core pharmacy operations
 *   never depend on an external network API.
 * - Never auto-saves or overwrites verified local medicines.
 * - Every suggestion is explicitly marked `{ verified: false, source }`.
 * - Valid responses are cached in memory with a bounded TTL to prevent redundant calls.
 */

const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;
const cache = new Map();

const getCached = (key) => {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return undefined;
  }
  return entry.value;
};

const setCached = (key, value) => {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
};

/**
 * Custom HTTP provider adapter (configured via EXTERNAL_BARCODE_PROVIDER=http
 * and EXTERNAL_BARCODE_API_URL=https://.../lookup?barcode={code}).
 */
const httpExternalProvider = async (code) => {
  const template = process.env.EXTERNAL_BARCODE_API_URL;
  if (!template) return [];

  const url = template.includes("{code}")
    ? template.replace("{code}", encodeURIComponent(code))
    : `${template}${template.includes("?") ? "&" : "?"}barcode=${encodeURIComponent(code)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const headers = { Accept: "application/json" };
    if (process.env.EXTERNAL_BARCODE_API_KEY) {
      headers["X-API-Key"] = process.env.EXTERNAL_BARCODE_API_KEY;
    }
    const res = await fetch(url, { headers, signal: controller.signal });
    if (!res.ok) return [];
    const json = await res.json();
    const list = Array.isArray(json?.suggestions)
      ? json.suggestions
      : json?.brandName
        ? [json]
        : [];
    return list.slice(0, 3).map((item) => ({
      brandName: String(item.brandName ?? "").trim() || undefined,
      genericName: String(item.genericName ?? "").trim() || undefined,
      activeIngredient: String(item.activeIngredient ?? "").trim() || undefined,
      concentration: String(item.concentration ?? "").trim() || undefined,
      dosageForm: String(item.dosageForm ?? "").trim() || undefined,
      manufacturer: String(item.manufacturer ?? "").trim() || undefined,
      source: "external_http",
      verified: false,
    }));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Queries the configured external barcode provider (if any) for unverified suggestions.
 * @param {string} barcode Normalized barcode string
 */
export const lookupExternalBarcodeSuggestions = async (barcode) => {
  const provider = (process.env.EXTERNAL_BARCODE_PROVIDER ?? "none").toLowerCase();
  if (!barcode || provider === "none") return [];

  const cacheKey = `${provider}:${barcode}`;
  const cached = getCached(cacheKey);
  if (cached !== undefined) return cached;

  let suggestions = [];
  if (provider === "http") {
    suggestions = await httpExternalProvider(barcode);
  }

  setCached(cacheKey, suggestions);
  return suggestions;
};

export const clearExternalBarcodeCache = () => cache.clear();
