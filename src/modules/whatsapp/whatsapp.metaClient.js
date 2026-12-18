/**
 * Official Meta WhatsApp Cloud API Graph Client.
 *
 * Handles:
 * - Embedded Signup authorization code -> access token exchange
 * - WABA & registered phone number verification/retrieval
 * - WABA webhook app subscription
 * - Message dispatch (template messages & 24h customer-service-window text messages)
 * - Structured Meta Graph API error classification (including OAuth token expiration code 190)
 *
 * Security:
 * - Never logs access tokens or app secrets.
 * - Accepts injectable `fetchImpl` for deterministic, network-free automated testing.
 */
import {
  isWhatsappEnabled,
  WHATSAPP_API_VERSION,
  WHATSAPP_APP_ID,
  WHATSAPP_APP_SECRET,
} from "../../config.js";

const GRAPH_BASE = "https://graph.facebook.com";
const META_FETCH_TIMEOUT_MS = 15_000;

/**
 * Hard safety gate preventing any outbound HTTP call to Meta Graph API while
 * WhatsApp is temporarily disabled (`WHATSAPP_ENABLED=false`) pending Meta Business Verification.
 */
const assertMetaWhatsappEnabled = () => {
  if (!isWhatsappEnabled()) {
    throw new MetaWhatsAppApiError({
      message:
        "WhatsApp integration is temporarily disabled pending Meta Business Verification.",
      httpStatus: 503,
      errorCode: "WHATSAPP_TEMPORARILY_DISABLED",
    });
  }
};

const fetchWithTimeout = async (fetchImpl, url, options = {}) => {
  assertMetaWhatsappEnabled();
  if (options.signal) {
    return fetchImpl(url, options);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), META_FETCH_TIMEOUT_MS);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err?.name === "AbortError") {
      throw new MetaWhatsAppApiError({
        message: "Meta Graph API request timed out",
        httpStatus: 504,
        errorCode: "META_API_TIMEOUT",
      });
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
};

export class MetaWhatsAppApiError extends Error {
  constructor({
    message,
    httpStatus = 502,
    metaCode = null,
    metaSubcode = null,
    fbtraceId = null,
    errorCode = "META_API_ERROR",
    isTokenExpired = false,
    issues = undefined,
  }) {
    const clientFacingStatus =
      (httpStatus >= 400 && httpStatus < 500) || httpStatus === 503
        ? httpStatus
        : 502;
    super(message, {
      cause: {
        status: clientFacingStatus,
        code: errorCode,
        metaCode,
        metaSubcode,
        fbtraceId,
        ...(issues ? { issues } : {}),
      },
    });
    this.name = "MetaWhatsAppApiError";
    this.httpStatus = httpStatus;
    this.metaCode = metaCode;
    this.metaSubcode = metaSubcode;
    this.fbtraceId = fbtraceId;
    this.errorCode = errorCode;
    this.isTokenExpired = isTokenExpired;
  }
}

export const getGraphVersion = () => {
  const v = String(WHATSAPP_API_VERSION ?? "").trim();
  return /^v\d+\.\d+$/.test(v) ? v : "v21.0";
};

const parseMetaError = async (res, fallbackMessage) => {
  let parsed = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  const metaErr = parsed?.error ?? null;
  const metaCode = metaErr?.code ?? null;
  const metaSubcode = metaErr?.error_subcode ?? null;
  const fbtraceId = metaErr?.fbtrace_id ?? null;
  const msg = metaErr?.message || fallbackMessage || `Meta API HTTP ${res.status}`;
  // Meta OAuth code 190 = Invalid / expired / revoked access token
  const isTokenExpired =
    metaCode === 190 ||
    res.status === 401 ||
    /session has expired|error validating access token|invalid oauth/i.test(msg);

  // Meta OAuth code 100 / subcode 36008 = redirect_uri mismatch or non-System-User config_id
  const isRedirectUriMismatch =
    metaCode === 100 &&
    (metaSubcode === 36008 || /redirect_uri/i.test(msg));

  const errorCode = isTokenExpired
    ? "WHATSAPP_TOKEN_EXPIRED"
    : isRedirectUriMismatch
      ? "META_OAUTH_REDIRECT_URI_MISMATCH"
      : "META_API_ERROR";

  const issues = isRedirectUriMismatch
    ? {
        oauth:
          "Meta rejected the OAuth verification code due to a redirect_uri mismatch (code 100 / subcode 36008). Verify in Meta App Dashboard -> Facebook Login for Business -> Configurations that your Configuration ID uses Login variation 'WhatsApp Embedded Signup' and Access token 'System-user access token' (not 'User access token'), and that your app origin is listed under Allowed Domains for the JavaScript SDK.",
      }
    : undefined;

  return new MetaWhatsAppApiError({
    message: msg,
    httpStatus: res.status,
    metaCode,
    metaSubcode,
    fbtraceId,
    errorCode,
    isTokenExpired,
    issues,
  });
};

/**
 * Normalizes a recipient phone number to E.164 digits (no leading '+', spaces, or symbols).
 * Defaults local Egyptian 01x numbers (11 digits starting with 01) to 201x.
 */
export const normalizeWhatsAppRecipientPhone = (rawPhone) => {
  let digits = String(rawPhone ?? "")
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[^\d]/g, "");

  if (digits.startsWith("00")) {
    digits = digits.slice(2);
  }
  // Common Egyptian mobile local format: 010/011/012/015 (11 digits) -> 201...
  if (/^01[0125]\d{8}$/.test(digits)) {
    digits = `2${digits}`;
  }
  if (!/^[1-9]\d{7,14}$/.test(digits)) {
    return null;
  }
  return digits;
};

/**
 * Exchanges a Meta Embedded Signup OAuth `code` for a Business Integration System User
 * access token via server-to-server `POST /{apiVersion}/oauth/access_token`.
 *
 * Security & Meta OAuth spec:
 * - Uses `POST` JSON body so `client_secret` and `code` are never placed in URL query strings.
 * - Includes `grant_type: "authorization_code"` per Meta's WhatsApp Embedded Signup docs.
 * - Omits `redirect_uri` for Facebook JS SDK (`FB.login`) Embedded Signup flows; only sends
 *   `redirect_uri` when explicitly validated and supplied by a redirect-based OAuth dialog.
 * - Never retries the same single-use `code` (Meta invalidates codes immediately on first call).
 */
export const exchangeEmbeddedSignupCode = async ({
  code,
  redirectUri = null,
  appId = WHATSAPP_APP_ID,
  appSecret = WHATSAPP_APP_SECRET,
  apiVersion = getGraphVersion(),
  fetchImpl = globalThis.fetch,
}) => {
  const cleanAppId = String(appId ?? "").trim();
  const cleanAppSecret = String(appSecret ?? "").trim();
  const cleanCode = String(code ?? "").trim();
  const cleanVersion = String(apiVersion ?? "").trim() || getGraphVersion();
  const cleanRedirectUri =
    typeof redirectUri === "string" && redirectUri.trim().length > 0
      ? redirectUri.trim()
      : null;

  if (!cleanAppId || !cleanAppSecret) {
    throw new MetaWhatsAppApiError({
      message:
        "Meta Embedded Signup is not configured on the server (missing WHATSAPP_APP_ID or WHATSAPP_APP_SECRET)",
      httpStatus: 500,
      errorCode: "WHATSAPP_EMBEDDED_SIGNUP_NOT_CONFIGURED",
    });
  }

  if (!cleanCode) {
    throw new MetaWhatsAppApiError({
      message: "Missing Meta authorization code",
      httpStatus: 400,
      errorCode: "META_OAUTH_MISSING_CODE",
    });
  }

  const body = {
    client_id: cleanAppId,
    client_secret: cleanAppSecret,
    code: cleanCode,
    grant_type: "authorization_code",
  };
  if (cleanRedirectUri) {
    body.redirect_uri = cleanRedirectUri;
  }

  const url = `${GRAPH_BASE}/${cleanVersion}/oauth/access_token`;
  const res = await fetchWithTimeout(fetchImpl, url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw await parseMetaError(res, "Failed to exchange Meta authorization code");
  }
  const data = await res.json();
  if (!data?.access_token) {
    throw new MetaWhatsAppApiError({
      message: "Meta OAuth response did not include an access token",
      httpStatus: 502,
      errorCode: "META_OAUTH_MISSING_TOKEN",
    });
  }

  const expiresInSec = Number(data.expires_in);
  const tokenExpiresAt =
    Number.isFinite(expiresInSec) && expiresInSec > 0
      ? new Date(Date.now() + expiresInSec * 1000)
      : null;

  return {
    accessToken: data.access_token,
    tokenType: data.token_type || "bearer",
    tokenExpiresAt,
  };
};

/**
 * Fallback helper: inspects a newly exchanged business access token via Meta's
 * `/debug_token` endpoint (app token passed in Authorization header, never query string)
 * to recover granted WABA IDs from `granular_scopes` if `WA_EMBEDDED_SIGNUP` postMessage
 * metadata was unavailable.
 */
export const inspectDebugTokenWabaIds = async ({
  accessToken,
  appId = WHATSAPP_APP_ID,
  appSecret = WHATSAPP_APP_SECRET,
  apiVersion = getGraphVersion(),
  fetchImpl = globalThis.fetch,
}) => {
  const cleanAppId = String(appId ?? "").trim();
  const cleanAppSecret = String(appSecret ?? "").trim();
  if (!accessToken || !cleanAppId || !cleanAppSecret) {
    return [];
  }

  const params = new URLSearchParams({ input_token: accessToken });
  const url = `${GRAPH_BASE}/${apiVersion}/debug_token?${params.toString()}`;
  const res = await fetchWithTimeout(fetchImpl, url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${cleanAppId}|${cleanAppSecret}`,
      Accept: "application/json",
    },
  });
  if (!res.ok) {
    return [];
  }
  const parsed = await res.json().catch(() => null);
  const scopes = parsed?.data?.granular_scopes;
  if (!Array.isArray(scopes)) return [];

  const wabaIds = [];
  for (const entry of scopes) {
    if (
      (entry?.scope === "whatsapp_business_management" ||
        entry?.scope === "whatsapp_business_messaging") &&
      Array.isArray(entry?.target_ids)
    ) {
      for (const id of entry.target_ids) {
        const cleanId = String(id ?? "").trim();
        if (cleanId && !wabaIds.includes(cleanId)) {
          wabaIds.push(cleanId);
        }
      }
    }
  }
  return wabaIds;
};

/**
 * Inspects a WhatsApp Business Account & retrieves its registered phone numbers.
 */
export const fetchWabaPhoneNumbers = async ({
  wabaId,
  accessToken,
  apiVersion = getGraphVersion(),
  fetchImpl = globalThis.fetch,
}) => {
  const fields = "id,display_phone_number,verified_name,quality_rating,status";
  const url = `${GRAPH_BASE}/${apiVersion}/${encodeURIComponent(wabaId)}/phone_numbers?fields=${fields}`;
  const res = await fetchWithTimeout(fetchImpl, url, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw await parseMetaError(res, "Failed to retrieve WhatsApp Business phone numbers");
  }
  const data = await res.json();
  return Array.isArray(data?.data) ? data.data : [];
};

/**
 * Fetches metadata for a specific WhatsApp Phone Number ID and validates token ownership.
 */
export const fetchPhoneNumberDetails = async ({
  phoneNumberId,
  accessToken,
  apiVersion = getGraphVersion(),
  fetchImpl = globalThis.fetch,
}) => {
  const fields = "id,display_phone_number,verified_name,quality_rating,status";
  const url = `${GRAPH_BASE}/${apiVersion}/${encodeURIComponent(phoneNumberId)}?fields=${fields}`;
  const res = await fetchWithTimeout(fetchImpl, url, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw await parseMetaError(res, "Failed to validate WhatsApp phone number");
  }
  return res.json();
};

/**
 * Fetches approved message templates configured on the tenant's WABA.
 */
export const fetchWabaTemplates = async ({
  wabaId,
  accessToken,
  apiVersion = getGraphVersion(),
  fetchImpl = globalThis.fetch,
}) => {
  const fields = "name,language,category,status";
  const url = `${GRAPH_BASE}/${apiVersion}/${encodeURIComponent(wabaId)}/message_templates?fields=${fields}&limit=100`;
  const res = await fetchWithTimeout(fetchImpl, url, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw await parseMetaError(res, "Failed to fetch WhatsApp message templates");
  }
  const data = await res.json();
  return Array.isArray(data?.data) ? data.data : [];
};

/**
 * Subscribes the Meta App to webhooks on the tenant's WhatsApp Business Account.
 */
export const subscribeAppToWaba = async ({
  wabaId,
  accessToken,
  apiVersion = getGraphVersion(),
  fetchImpl = globalThis.fetch,
}) => {
  const url = `${GRAPH_BASE}/${apiVersion}/${encodeURIComponent(wabaId)}/subscribed_apps`;
  const res = await fetchWithTimeout(fetchImpl, url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
  });
  if (!res.ok) {
    throw await parseMetaError(res, "Failed to subscribe app to WABA webhooks");
  }
  const data = await res.json();
  return Boolean(data?.success !== false);
};

/**
 * Sends either an approved WhatsApp Template message or a free-form Text message
 * using the specified `phoneNumberId` and `accessToken`.
 */
export const sendMetaCloudApiMessage = async ({
  phoneNumberId,
  accessToken,
  recipientPhone,
  messageType = "text",
  bodyText = "",
  templateName = "",
  languageCode = "ar",
  templateComponents = [],
  apiVersion = getGraphVersion(),
  fetchImpl = globalThis.fetch,
}) => {
  const url = `${GRAPH_BASE}/${apiVersion}/${encodeURIComponent(phoneNumberId)}/messages`;
  const payload =
    messageType === "template"
      ? {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: recipientPhone,
          type: "template",
          template: {
            name: templateName,
            language: { code: languageCode || "ar" },
            ...(Array.isArray(templateComponents) && templateComponents.length > 0
              ? { components: templateComponents }
              : {}),
          },
        }
      : {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: recipientPhone,
          type: "text",
          text: {
            preview_url: false,
            body: bodyText,
          },
        };

  const res = await fetchWithTimeout(fetchImpl, url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    throw await parseMetaError(res, "Meta WhatsApp message send failed");
  }
  const data = await res.json();
  return {
    messageId: data?.messages?.[0]?.id ?? null,
    waId: data?.contacts?.[0]?.wa_id ?? recipientPhone,
    rawStatus: data?.messages?.[0]?.message_status ?? "accepted",
  };
};
