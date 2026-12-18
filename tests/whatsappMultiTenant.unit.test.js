import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

// WhatsApp integration is temporarily disabled by default (WHATSAPP_ENABLED=false)
// pending Meta Business Verification. Enable it strictly within this suite so we
// continuously verify the preserved multi-tenant implementation remains ready for
// instant reactivation.
let prevWhatsappEnabled;
before(() => {
  prevWhatsappEnabled = process.env.WHATSAPP_ENABLED;
  process.env.WHATSAPP_ENABLED = "true";
});
after(() => {
  if (prevWhatsappEnabled === undefined) delete process.env.WHATSAPP_ENABLED;
  else process.env.WHATSAPP_ENABLED = prevWhatsappEnabled;
});
import {
  ActivityActionEnum,
  RoleEnum,
  WhatsappConnectionStatusEnum,
  WhatsappMessageStatusEnum,
} from "../src/common/enum/index.js";
import {
  decryptWhatsappToken,
  encryptWhatsappToken,
} from "../src/common/security/encryption.security.js";
import {
  completeEmbeddedSignup,
  disconnectTenantWhatsapp,
  serializeWhatsappIntegration,
  startEmbeddedSignup,
  validateEmbeddedSignupRedirectUri,
} from "../src/modules/whatsapp/whatsapp.integration.service.js";
import {
  exchangeEmbeddedSignupCode,
  MetaWhatsAppApiError,
} from "../src/modules/whatsapp/whatsapp.metaClient.js";
import {
  sendWhatsAppMessage,
  WhatsAppMessagingError,
} from "../src/modules/whatsapp/whatsapp.provider.js";
import {
  assertValidWebhookSignature,
  processMetaWebhookPayload,
  verifyWebhookChallenge,
} from "../src/modules/whatsapp/whatsapp.webhook.service.js";
import { authorizationMiddleware } from "../src/middleware/authorization.middleware.js";

/**
 * In-memory repositories for deterministic, network-free, zero-real-message testing
 * of all 14 multi-tenant WhatsApp Cloud API scenarios.
 */
function createInMemoryWhatsappStores() {
  const integrations = new Map(); // ownerId -> doc
  const states = new Map(); // stateHash -> doc
  const messageLogs = [];
  const webhookEvents = new Set();
  const customers = new Map(); // `${ownerId}:${id}` -> doc
  const auditLogs = [];

  const integrationModel = {
    findOne(filter) {
      const match = () => {
        for (const doc of integrations.values()) {
          if (filter.ownerId && typeof filter.ownerId === "object" && filter.ownerId.$ne) {
            if (String(doc.ownerId) === String(filter.ownerId.$ne)) continue;
          } else if (filter.ownerId && String(doc.ownerId) !== String(filter.ownerId)) {
            continue;
          }
          if (filter.phoneNumberId && doc.phoneNumberId !== filter.phoneNumberId) {
            continue;
          }
          return {
            ...doc,
            save: async function save() {
              integrations.set(String(this.ownerId), { ...this });
              return this;
            },
            toObject: function toObject() {
              const copy = { ...this };
              delete copy.save;
              delete copy.toObject;
              return copy;
            },
          };
        }
        return null;
      };
      const obj = match();
      const wrap = {
        select: () => ({ lean: async () => obj }),
        lean: async () => obj,
        then: (res, rej) => Promise.resolve(obj).then(res, rej),
      };
      return wrap;
    },
    findOneAndUpdate(filter, update) {
      const key = String(filter.ownerId);
      const prev = integrations.get(key) ?? {
        _id: `wa_int_${integrations.size + 1}`,
        ownerId: filter.ownerId,
        templates: [],
      };
      const next = { ...prev, ...(update.$set ?? {}) };
      integrations.set(key, next);
      return {
        lean: async () => ({ ...next }),
        then: (res, rej) => Promise.resolve({ ...next }).then(res, rej),
        catch: (rej) => Promise.resolve({ ...next }).catch(rej),
      };
    },
    async updateOne(filter, update) {
      for (const [k, doc] of integrations.entries()) {
        if (filter._id && String(doc._id) !== String(filter._id)) continue;
        integrations.set(k, { ...doc, ...(update.$set ?? {}) });
      }
    },
    async updateMany(filter, update) {
      for (const [k, doc] of integrations.entries()) {
        if (filter.wabaId && doc.wabaId !== filter.wabaId) continue;
        integrations.set(k, { ...doc, ...(update.$set ?? {}) });
      }
    },
  };

  const stateModel = {
    async create(doc) {
      states.set(doc.stateHash, { ...doc, consumedAt: null });
      return doc;
    },
    async findOneAndUpdate(filter, update) {
      const existing = states.get(filter.stateHash);
      if (!existing) return null;
      if (String(existing.ownerId) !== String(filter.ownerId)) return null;
      if (String(existing.userId) !== String(filter.userId)) return null;
      if (existing.consumedAt !== null) return null;
      if (existing.expiresAt <= new Date()) return null;
      const updated = { ...existing, ...(update.$set ?? {}) };
      states.set(filter.stateHash, updated);
      return updated;
    },
  };

  const messageLogModel = {
    findOne(filter) {
      const found =
        messageLogs.find(
          (m) =>
            (!filter.ownerId || String(m.ownerId) === String(filter.ownerId)) &&
            (!filter.idempotencyKey || m.idempotencyKey === filter.idempotencyKey) &&
            (!filter.metaMessageId || m.metaMessageId === filter.metaMessageId),
        ) ?? null;
      return { lean: async () => found };
    },
    async create(doc) {
      const item = {
        _id: `msg_${messageLogs.length + 1}`,
        statusHistory: [],
        ...doc,
      };
      messageLogs.push(item);
      return item;
    },
    async updateOne(filter, update) {
      const target = messageLogs.find(
        (m) =>
          String(m.ownerId) === String(filter.ownerId) &&
          m.metaMessageId === filter.metaMessageId,
      );
      if (!target) return;
      Object.assign(target, update.$set ?? {});
      if (update.$push?.statusHistory) {
        target.statusHistory = [
          ...(target.statusHistory ?? []),
          update.$push.statusHistory,
        ];
      }
    },
  };

  const webhookEventModel = {
    async create(doc) {
      if (webhookEvents.has(doc.eventKey)) {
        const dupErr = new Error("Duplicate webhook event");
        dupErr.code = 11000;
        throw dupErr;
      }
      webhookEvents.add(doc.eventKey);
      return doc;
    },
  };

  const customerModel = {
    add(doc) {
      customers.set(`${doc.ownerId}:${doc._id}`, { ...doc });
    },
    findOne(filter) {
      let found = null;
      for (const c of customers.values()) {
        if (String(c.ownerId) !== String(filter.ownerId)) continue;
        if (filter._id && String(c._id) !== String(filter._id)) continue;
        if (filter.$or) {
          const matchesPhone = filter.$or.some((clause) => {
            if (clause.normalizedPhone?.$in) {
              return clause.normalizedPhone.$in.includes(c.normalizedPhone);
            }
            if (clause.phone?.$in) {
              return clause.phone.$in.includes(c.phone);
            }
            return false;
          });
          if (!matchesPhone) continue;
        }
        found = { ...c };
        break;
      }
      return {
        select: () => ({ lean: async () => found }),
        lean: async () => found,
      };
    },
    async updateOne(filter, update) {
      const key = `${filter.ownerId}:${filter._id}`;
      const existing = customers.get(key);
      if (existing) {
        customers.set(key, { ...existing, ...(update.$set ?? {}) });
      }
    },
    get(ownerId, id) {
      return customers.get(`${ownerId}:${id}`) ?? null;
    },
  };

  const logActivityMock = async (entry) => {
    auditLogs.push(entry);
  };

  return {
    integrations,
    messageLogs,
    webhookEvents,
    auditLogs,
    deps: {
      integrationModel,
      stateModel,
      messageLogModel,
      webhookEventModel,
      customerModel,
      logActivity: logActivityMock,
      appId: "meta_app_id_test",
      appSecret: "meta_app_secret_test",
    },
  };
}

function makeMockMetaFetch({
  tokensByCode = {},
  phonesById = {},
  phonesByWabaId = {},
  debugTokenWabas = {},
  sendHandler = null,
} = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, method: options.method || "GET", headers: options.headers, body: options.body });
    const u = String(url);

    // 1. OAuth code exchange (POST JSON body with grant_type=authorization_code)
    if (u.includes("/oauth/access_token")) {
      const parsedUrl = new URL(u);
      const parsedBody =
        typeof options.body === "string" && options.body
          ? JSON.parse(options.body)
          : {};
      const code = parsedBody.code ?? parsedUrl.searchParams.get("code");
      const tokenEntry = tokensByCode[code];
      if (!tokenEntry) {
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: { message: "Invalid OAuth code", code: 100 } }),
        };
      }
      if (tokenEntry.error) {
        return {
          ok: false,
          status: tokenEntry.status ?? 400,
          json: async () => ({ error: tokenEntry.error }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => tokenEntry,
      };
    }

    // 1b. debug_token WABA fallback
    if (u.includes("/debug_token")) {
      const parsedUrl = new URL(u);
      const inputToken = parsedUrl.searchParams.get("input_token");
      const targetIds = debugTokenWabas[inputToken] ?? [];
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            granular_scopes: targetIds.length
              ? [{ scope: "whatsapp_business_management", target_ids: targetIds }]
              : [],
          },
        }),
      };
    }

    // 2. WABA webhook subscription
    if (u.includes("/subscribed_apps")) {
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    }

    // 2b. WABA phone numbers list
    if (u.includes("/phone_numbers?")) {
      for (const [wabaId, list] of Object.entries(phonesByWabaId)) {
        if (u.includes(`/${wabaId}/phone_numbers?`)) {
          return { ok: true, status: 200, json: async () => ({ data: list }) };
        }
      }
    }

    // 3. Send WhatsApp message
    if (u.includes("/messages") && options.method === "POST") {
      if (sendHandler) return sendHandler(u, options);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          messages: [{ id: `wamid.mock.${calls.length}` }],
        }),
      };
    }

    // 4. Phone number metadata lookup
    for (const [phoneId, meta] of Object.entries(phonesById)) {
      if (u.includes(`/${phoneId}?`)) {
        return { ok: true, status: 200, json: async () => meta };
      }
    }

    return {
      ok: false,
      status: 404,
      json: async () => ({ error: { message: "Not found" } }),
    };
  };
  return { fetchImpl, calls };
}

test("Encryption helper encrypts/decrypts WhatsApp tokens with AES-256-GCM and never stores plaintext", () => {
  const secretToken = "EAAG_super_secret_meta_token_123456";
  const encrypted = encryptWhatsappToken(secretToken);
  assert.ok(encrypted.startsWith("v1:"));
  assert.equal(encrypted.includes(secretToken), false);
  assert.equal(decryptWhatsappToken(encrypted), secretToken);
});

test("1, 2, 3, 4, 5. Two pharmacies connect independent numbers, send strictly from their own phoneNumberId, and remain completely isolated", async () => {
  const { integrations, auditLogs, deps } = createInMemoryWhatsappStores();

  const ownerA = { _id: "owner_a", ownerId: "owner_a", role: RoleEnum.OWNER };
  const ownerB = { _id: "owner_b", ownerId: "owner_b", role: RoleEnum.OWNER };

  const { fetchImpl, calls } = makeMockMetaFetch({
    tokensByCode: {
      code_pharmacy_a: { access_token: "TOKEN_PHARMACY_A_SECRET", expires_in: 5184000 },
      code_pharmacy_b: { access_token: "TOKEN_PHARMACY_B_SECRET", expires_in: 5184000 },
      code_hijack: { access_token: "TOKEN_HIJACK", expires_in: 5184000 },
    },
    phonesById: {
      "111000111": {
        id: "111000111",
        display_phone_number: "+20 100 111 1111",
        verified_name: "Pharmacy A",
        quality_rating: "GREEN",
      },
      "222000222": {
        id: "222000222",
        display_phone_number: "+20 100 222 2222",
        verified_name: "Pharmacy B",
        quality_rating: "GREEN",
      },
    },
  });

  // 1. Pharmacy A connects its own WhatsApp Business number
  const startA = await startEmbeddedSignup(ownerA, deps);
  const connA = await completeEmbeddedSignup(
    {
      code: "code_pharmacy_a",
      state: startA.state,
      wabaId: "waba_a",
      phoneNumberId: "111000111",
    },
    ownerA,
    "127.0.0.1",
    { ...deps, fetchImpl },
  );
  assert.equal(connA.connected, true);
  assert.equal(connA.phoneNumberId, "111000111");
  assert.equal(connA.displayPhoneNumber, "+20 100 111 1111");
  assert.equal(connA.verifiedName, "Pharmacy A");
  // NEVER exposes raw or encrypted access token in API response!
  assert.equal("encryptedAccessToken" in connA, false);
  assert.equal("accessToken" in connA, false);

  // Confirm DB stores encrypted token, never plaintext
  const storedA = integrations.get("owner_a");
  assert.ok(storedA.encryptedAccessToken.startsWith("v1:"));
  assert.equal(
    storedA.encryptedAccessToken.includes("TOKEN_PHARMACY_A_SECRET"),
    false,
  );

  // 2. Pharmacy B connects a DIFFERENT WhatsApp Business number
  const startB = await startEmbeddedSignup(ownerB, deps);
  const connB = await completeEmbeddedSignup(
    {
      code: "code_pharmacy_b",
      state: startB.state,
      wabaId: "waba_b",
      phoneNumberId: "222000222",
    },
    ownerB,
    "127.0.0.1",
    { ...deps, fetchImpl },
  );
  assert.equal(connB.connected, true);
  assert.equal(connB.phoneNumberId, "222000222");
  assert.equal(connB.verifiedName, "Pharmacy B");

  // 5a. Cross-tenant phoneNumberId hijack attempt MUST fail with 409 Conflict
  const startB2 = await startEmbeddedSignup(ownerB, deps);
  await assert.rejects(
    () =>
      completeEmbeddedSignup(
        {
          code: "code_hijack",
          state: startB2.state,
          wabaId: "waba_b",
          phoneNumberId: "111000111", // Belongs to Pharmacy A!
        },
        ownerB,
        "127.0.0.1",
        { ...deps, fetchImpl },
      ),
    (err) => err?.cause?.status === 409,
  );

  // 5b. Cross-tenant CSRF state replay MUST fail
  const startAForReplay = await startEmbeddedSignup(ownerA, deps);
  await assert.rejects(
    () =>
      completeEmbeddedSignup(
        {
          code: "code_pharmacy_b",
          state: startAForReplay.state, // Owned by Pharmacy A, submitted by Pharmacy B!
          wabaId: "waba_b",
          phoneNumberId: "222000222",
        },
        ownerB,
        "127.0.0.1",
        { ...deps, fetchImpl },
      ),
    (err) => err?.cause?.status === 400,
  );

  // 3. Pharmacy A sends a message -> MUST hit /111000111/messages with Pharmacy A's token
  const resA = await sendWhatsAppMessage(
    {
      tenantId: "owner_a",
      recipientPhone: "+20 100 555 0001",
      message: "Hello from Pharmacy A",
    },
    { ...deps, fetchImpl, useTestOutbox: false },
  );
  assert.equal(resA.delivered, true);
  assert.equal(resA.phoneNumberId, "111000111");
  const sendCallA = calls.at(-1);
  assert.ok(sendCallA.url.includes("/111000111/messages"));
  assert.equal(sendCallA.headers.Authorization, "Bearer TOKEN_PHARMACY_A_SECRET");

  // 4. Pharmacy B sends a message -> MUST hit /222000222/messages with Pharmacy B's token
  const resB = await sendWhatsAppMessage(
    {
      tenantId: "owner_b",
      recipientPhone: "01005550002",
      message: "Hello from Pharmacy B",
    },
    { ...deps, fetchImpl, useTestOutbox: false },
  );
  assert.equal(resB.delivered, true);
  assert.equal(resB.phoneNumberId, "222000222");
  const sendCallB = calls.at(-1);
  assert.ok(sendCallB.url.includes("/222000222/messages"));
  assert.equal(sendCallB.headers.Authorization, "Bearer TOKEN_PHARMACY_B_SECRET");
  assert.equal(JSON.parse(sendCallB.body).to, "201005550002");

  // Audit logs recorded connections without any token substring
  assert.ok(
    auditLogs.some((l) => l.action === ActivityActionEnum.WHATSAPP_CONNECTED),
  );
  assert.equal(JSON.stringify(auditLogs).includes("TOKEN_PHARMACY_A_SECRET"), false);
});

test("6, 7, 8, 9. Missing connection, expired/revoked token, invalid recipient, and Meta API failure are handled safely", async () => {
  const { integrations, messageLogs, deps } = createInMemoryWhatsappStores();

  // 6. Missing WhatsApp connection -> explicit WHATSAPP_NOT_CONNECTED (NO silent global fallback!)
  await assert.rejects(
    () =>
      sendWhatsAppMessage(
        {
          tenantId: "unconnected_owner",
          recipientPhone: "+201001234567",
          message: "Test",
        },
        { ...deps, useTestOutbox: false },
      ),
    (err) => err instanceof WhatsAppMessagingError && err.code === "WHATSAPP_NOT_CONNECTED",
  );

  // 8. Invalid recipient phone -> WHATSAPP_INVALID_RECIPIENT
  await assert.rejects(
    () =>
      sendWhatsAppMessage(
        {
          tenantId: "unconnected_owner",
          recipientPhone: "abc-12",
          message: "Test",
        },
        { ...deps, useTestOutbox: false },
      ),
    (err) => err instanceof WhatsAppMessagingError && err.code === "WHATSAPP_INVALID_RECIPIENT",
  );

  // 7a. Locally expired token -> marks connectionStatus = token_expired and throws WHATSAPP_TOKEN_EXPIRED
  integrations.set("expired_owner", {
    _id: "wa_exp_1",
    ownerId: "expired_owner",
    phoneNumberId: "333000333",
    encryptedAccessToken: encryptWhatsappToken("EXPIRED_TOKEN"),
    tokenExpiresAt: new Date(Date.now() - 60_000),
    connectionStatus: WhatsappConnectionStatusEnum.CONNECTED,
  });

  await assert.rejects(
    () =>
      sendWhatsAppMessage(
        {
          tenantId: "expired_owner",
          recipientPhone: "+201001234567",
          message: "Test",
        },
        { ...deps, useTestOutbox: false },
      ),
    (err) => err instanceof WhatsAppMessagingError && err.code === "WHATSAPP_TOKEN_EXPIRED",
  );
  assert.equal(
    integrations.get("expired_owner").connectionStatus,
    WhatsappConnectionStatusEnum.TOKEN_EXPIRED,
  );

  // 7b. Meta OAuth code 190 revoked token -> automatically transitions status to token_expired
  integrations.set("revoked_owner", {
    _id: "wa_rev_1",
    ownerId: "revoked_owner",
    phoneNumberId: "444000444",
    encryptedAccessToken: encryptWhatsappToken("REVOKED_TOKEN"),
    tokenExpiresAt: null,
    connectionStatus: WhatsappConnectionStatusEnum.CONNECTED,
  });
  const revokedMock = makeMockMetaFetch({
    sendHandler: async () => ({
      ok: false,
      status: 401,
      json: async () => ({
        error: { message: "Error validating access token", code: 190 },
      }),
    }),
  });
  await assert.rejects(
    () =>
      sendWhatsAppMessage(
        {
          tenantId: "revoked_owner",
          recipientPhone: "+201001234567",
          message: "Test",
        },
        { ...deps, fetchImpl: revokedMock.fetchImpl, useTestOutbox: false },
      ),
    (err) => err instanceof WhatsAppMessagingError && err.code === "WHATSAPP_TOKEN_EXPIRED",
  );
  assert.equal(
    integrations.get("revoked_owner").connectionStatus,
    WhatsappConnectionStatusEnum.TOKEN_EXPIRED,
  );

  // 9. Meta API transient 500 failure -> logs FAILED message without crashing or leaking tokens
  integrations.set("fail_owner", {
    _id: "wa_fail_1",
    ownerId: "fail_owner",
    phoneNumberId: "555000555",
    encryptedAccessToken: encryptWhatsappToken("VALID_TOKEN_555"),
    connectionStatus: WhatsappConnectionStatusEnum.CONNECTED,
  });
  const failMock = makeMockMetaFetch({
    sendHandler: async () => ({
      ok: false,
      status: 500,
      json: async () => ({
        error: { message: "Meta upstream service unavailable", code: 131000 },
      }),
    }),
  });
  await assert.rejects(
    () =>
      sendWhatsAppMessage(
        {
          tenantId: "fail_owner",
          recipientPhone: "+201001234567",
          message: "Order #100",
        },
        { ...deps, fetchImpl: failMock.fetchImpl, useTestOutbox: false },
      ),
    (err) => err instanceof WhatsAppMessagingError && err.code === "131000",
  );
  assert.equal(messageLogs.at(-1).status, WhatsappMessageStatusEnum.FAILED);
  assert.equal(
    JSON.stringify(messageLogs.at(-1)).includes("VALID_TOKEN_555"),
    false,
  );
});

test("10 & 11. Webhook challenge verification, HMAC-SHA256 signature verification, status updates, inbound opt-out, and duplicate deduplication", async () => {
  const { integrations, messageLogs, deps } = createInMemoryWhatsappStores();

  // 10a. GET verification challenge
  const challenge = verifyWebhookChallenge(
    {
      "hub.mode": "subscribe",
      "hub.verify_token": "my_verify_token_123",
      "hub.challenge": "99887766",
    },
    { verifyToken: "my_verify_token_123" },
  );
  assert.equal(challenge, "99887766");

  assert.throws(
    () =>
      verifyWebhookChallenge(
        {
          "hub.mode": "subscribe",
          "hub.verify_token": "wrong_token",
          "hub.challenge": "99887766",
        },
        { verifyToken: "my_verify_token_123" },
      ),
    (err) => err?.cause?.status === 403,
  );

  // 10b. POST HMAC-SHA256 signature verification
  const appSecret = "test_meta_app_secret";
  const rawPayload = Buffer.from(JSON.stringify({ object: "whatsapp_business_account" }));
  const validSig = `sha256=${crypto.createHmac("sha256", appSecret).update(rawPayload).digest("hex")}`;
  assert.equal(
    assertValidWebhookSignature({
      rawBody: rawPayload,
      signatureHeader: validSig,
      appSecret,
    }),
    true,
  );
  assert.throws(
    () =>
      assertValidWebhookSignature({
        rawBody: rawPayload,
        signatureHeader: "sha256=0000000000000000000000000000000000000000000000000000000000000000",
        appSecret,
      }),
    (err) => err?.cause?.status === 403,
  );

  // Setup Pharmacy A integration + sent message + customer
  integrations.set("owner_a", {
    _id: "wa_a",
    ownerId: "owner_a",
    phoneNumberId: "111000111",
    connectionStatus: WhatsappConnectionStatusEnum.CONNECTED,
  });
  await deps.messageLogModel.create({
    ownerId: "owner_a",
    channel: "tenant",
    direction: "outbound",
    phoneNumberId: "111000111",
    metaMessageId: "wamid.abc123",
    status: WhatsappMessageStatusEnum.SENT,
    statusHistory: [{ status: WhatsappMessageStatusEnum.SENT }],
  });
  deps.customerModel.add({
    _id: "cust_1",
    ownerId: "owner_a",
    phone: "01005559999",
    normalizedPhone: "01005559999",
    whatsappOptIn: true,
    whatsappOptOut: false,
  });

  const webhookBody = {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba_a",
        changes: [
          {
            field: "messages",
            value: {
              metadata: { phone_number_id: "111000111" },
              statuses: [
                {
                  id: "wamid.abc123",
                  status: "delivered",
                  timestamp: "1765100000",
                },
              ],
              messages: [
                {
                  id: "wamid.inbound.1",
                  from: "201005559999",
                  timestamp: "1765100100",
                  type: "text",
                  text: { body: "STOP" },
                },
              ],
            },
          },
        ],
      },
    ],
  };

  // First webhook processing -> updates delivery status & records inbound STOP opt-out
  const firstRun = await processMetaWebhookPayload(webhookBody, deps);
  assert.equal(firstRun.statusUpdates, 1);
  assert.equal(firstRun.inboundMessages, 1);
  assert.equal(firstRun.duplicatesSkipped, 0);
  assert.equal(messageLogs[0].status, WhatsappMessageStatusEnum.DELIVERED);
  assert.equal(messageLogs[0].statusHistory.length, 2);
  assert.equal(deps.customerModel.get("owner_a", "cust_1").whatsappOptOut, true);

  // 11. Duplicate webhook delivery -> MUST be idempotently skipped!
  const dupRun = await processMetaWebhookPayload(webhookBody, deps);
  assert.equal(dupRun.processed, 0);
  assert.equal(dupRun.duplicatesSkipped, 2);
  assert.equal(messageLogs[0].statusHistory.length, 2);
});

test("12, 13, 14. Disconnecting, reconnecting, and strict role authorization guards", async () => {
  const { integrations, auditLogs, deps } = createInMemoryWhatsappStores();
  const ownerA = { _id: "owner_a", ownerId: "owner_a", role: RoleEnum.OWNER };
  const staffA = { _id: "staff_a", ownerId: "owner_a", role: RoleEnum.STAFF };
  const superAdmin = { _id: "sa_1", ownerId: null, role: RoleEnum.SUPER_ADMIN };

  const { fetchImpl } = makeMockMetaFetch({
    tokensByCode: {
      code_initial: { access_token: "TOKEN_V1", expires_in: 5184000 },
      code_reconn: { access_token: "TOKEN_V2", expires_in: 5184000 },
    },
    phonesById: {
      "777000777": {
        id: "777000777",
        display_phone_number: "+20 100 777 7777",
        verified_name: "Pharmacy Seven",
        quality_rating: "GREEN",
      },
    },
  });

  // Connect initially
  const s1 = await startEmbeddedSignup(ownerA, deps);
  await completeEmbeddedSignup(
    { code: "code_initial", state: s1.state, wabaId: "waba_7", phoneNumberId: "777000777" },
    ownerA,
    "127.0.0.1",
    { ...deps, fetchImpl },
  );

  // 12. Disconnect clears encrypted token & phoneNumberId
  const disconnected = await disconnectTenantWhatsapp(ownerA, "127.0.0.1", deps);
  assert.equal(disconnected.connected, false);
  assert.equal(disconnected.connectionStatus, WhatsappConnectionStatusEnum.DISCONNECTED);
  assert.equal(integrations.get("owner_a").encryptedAccessToken, null);
  assert.equal(integrations.get("owner_a").phoneNumberId, null);
  assert.ok(
    auditLogs.some((l) => l.action === ActivityActionEnum.WHATSAPP_DISCONNECTED),
  );

  // 13. Reconnect restores connection & records WHATSAPP_RECONNECTED
  const s2 = await startEmbeddedSignup(ownerA, deps);
  const reconnected = await completeEmbeddedSignup(
    { code: "code_reconn", state: s2.state, wabaId: "waba_7", phoneNumberId: "777000777" },
    ownerA,
    "127.0.0.1",
    { ...deps, fetchImpl },
  );
  assert.equal(reconnected.connected, true);
  assert.equal(reconnected.phoneNumberId, "777000777");
  assert.ok(
    auditLogs.some((l) => l.action === ActivityActionEnum.WHATSAPP_RECONNECTED),
  );

  // 14. Unauthorized roles (Staff & Super Admin) CANNOT connect or disconnect a pharmacy's account
  await assert.rejects(
    () => startEmbeddedSignup(staffA, deps),
    (err) => err?.cause?.status === 403,
  );
  await assert.rejects(
    () => disconnectTenantWhatsapp(staffA, "127.0.0.1", deps),
    (err) => err?.cause?.status === 403,
  );
  await assert.rejects(
    () => startEmbeddedSignup(superAdmin, deps),
    (err) => err?.cause?.status === 403,
  );

  // Middleware role check: Owner & Staff cannot access Super Admin overview
  const superAdminGuard = authorizationMiddleware(RoleEnum.SUPER_ADMIN);
  assert.throws(
    () => superAdminGuard({ user: ownerA }, {}, () => {}),
    (err) => err?.cause?.status === 403,
  );
  assert.throws(
    () => superAdminGuard({ user: staffA }, {}, () => {}),
    (err) => err?.cause?.status === 403,
  );

  // Serializer NEVER exposes token fields even if passed a raw doc with encryptedAccessToken
  const safeDto = serializeWhatsappIntegration({
    ownerId: "owner_a",
    encryptedAccessToken: "v1:secret:tag:cipher",
    connectionStatus: WhatsappConnectionStatusEnum.CONNECTED,
  });
  assert.equal("encryptedAccessToken" in safeDto, false);
  assert.equal("accessToken" in safeDto, false);

  // Live Express HTTP route verification (401 unauthenticated, 403 invalid webhook verify token)
  const [{ createApp }, { default: request }] = await Promise.all([
    import("../src/app.js"),
    import("supertest"),
  ]);
  const app = createApp();
  assert.equal((await request(app).get("/whatsapp/connection")).status, 401);
  assert.equal((await request(app).post("/whatsapp/embedded-signup/start")).status, 401);
  assert.equal((await request(app).post("/whatsapp/connection/disconnect")).status, 401);
  assert.equal((await request(app).get("/whatsapp/admin/overview")).status, 401);
  assert.equal(
    (await request(app).get("/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=bad&hub.challenge=123")).status,
    403,
  );
  assert.equal(
    (await request(app).post("/whatsapp/webhook").send({ object: "whatsapp_business_account" })).status,
    403,
  );
});

test("15. Embedded Signup OAuth exchange uses POST JSON with grant_type=authorization_code, omits redirect_uri for JS SDK, validates redirectUri origins, classifies 36008 safely, and supports debug_token WABA fallback", async () => {
  // 15a. Verify POST body shape & zero secret/code exposure in URL query string
  const { fetchImpl, calls } = makeMockMetaFetch({
    tokensByCode: {
      sdk_code_1: { access_token: "BISU_TOKEN_1", token_type: "bearer" },
      redirect_code_1: { access_token: "BISU_TOKEN_2", token_type: "bearer" },
      code_36008: {
        status: 400,
        error: {
          message:
            "Error validating verification code. Please make sure your redirect_uri is identical to the one you used in the OAuth dialog request.",
          type: "OAuthException",
          code: 100,
          error_subcode: 36008,
          fbtrace_id: "FbTraceTest123",
        },
      },
    },
    debugTokenWabas: {
      BISU_TOKEN_1: ["waba_recovered_1"],
    },
    phonesByWabaId: {
      waba_recovered_1: [
        {
          id: "999000999",
          display_phone_number: "+20 100 999 9999",
          verified_name: "Recovered Pharmacy",
          quality_rating: "GREEN",
        },
      ],
    },
  });

  const directRes = await exchangeEmbeddedSignupCode({
    code: "sdk_code_1",
    appId: "app_123",
    appSecret: "super_secret_value",
    apiVersion: "v27.0",
    fetchImpl,
  });
  assert.equal(directRes.accessToken, "BISU_TOKEN_1");
  const tokenCall = calls.at(-1);
  assert.equal(tokenCall.method, "POST");
  assert.equal(tokenCall.url, "https://graph.facebook.com/v27.0/oauth/access_token");
  assert.equal(tokenCall.url.includes("super_secret_value"), false);
  assert.equal(tokenCall.url.includes("sdk_code_1"), false);
  const parsedBody = JSON.parse(tokenCall.body);
  assert.deepEqual(parsedBody, {
    client_id: "app_123",
    client_secret: "super_secret_value",
    code: "sdk_code_1",
    grant_type: "authorization_code",
  });
  assert.equal("redirect_uri" in parsedBody, false);

  // 15b. Strict redirectUri origin validation (no hardcoding, rejects untrusted origins / http remote / fragments)
  assert.equal(validateEmbeddedSignupRedirectUri(null, ["https://app.newlife.eg"]), null);
  assert.equal(validateEmbeddedSignupRedirectUri("", ["https://app.newlife.eg"]), null);
  assert.equal(
    validateEmbeddedSignupRedirectUri("https://app.newlife.eg/dashboard/whatsapp/", [
      "https://app.newlife.eg",
    ]),
    "https://app.newlife.eg/dashboard/whatsapp/",
  );
  assert.equal(
    validateEmbeddedSignupRedirectUri("http://localhost:3001/dashboard/whatsapp", [
      "http://localhost:3001",
    ]),
    "http://localhost:3001/dashboard/whatsapp",
  );
  assert.throws(
    () =>
      validateEmbeddedSignupRedirectUri("https://evil.example.com/callback", [
        "https://app.newlife.eg",
      ]),
    (err) => err?.cause?.status === 400,
  );
  assert.throws(
    () =>
      validateEmbeddedSignupRedirectUri("https://app.newlife.eg.evil.com/callback", [
        "https://app.newlife.eg",
      ]),
    (err) => err?.cause?.status === 400,
  );
  assert.throws(
    () =>
      validateEmbeddedSignupRedirectUri("http://app.newlife.eg/callback", [
        "http://app.newlife.eg",
      ]),
    (err) => err?.cause?.status === 400,
  );
  assert.throws(
    () =>
      validateEmbeddedSignupRedirectUri("https://app.newlife.eg/callback#frag", [
        "https://app.newlife.eg",
      ]),
    (err) => err?.cause?.status === 400,
  );

  // 15c. Explicit Meta subcode 36008 error classification -> HTTP 400 with actionable diagnostics & no secret leakage
  const { integrations, auditLogs, deps } = createInMemoryWhatsappStores();
  const owner = { _id: "owner_oauth", ownerId: "owner_oauth", role: RoleEnum.OWNER };
  const s36008 = await startEmbeddedSignup(owner, deps);
  await assert.rejects(
    () =>
      completeEmbeddedSignup(
        { code: "code_36008", state: s36008.state },
        owner,
        "127.0.0.1",
        { ...deps, fetchImpl, apiVersion: "v27.0" },
      ),
    (err) =>
      err instanceof MetaWhatsAppApiError &&
      err.cause?.status === 400 &&
      err.errorCode === "META_OAUTH_REDIRECT_URI_MISMATCH" &&
      err.metaCode === 100 &&
      err.metaSubcode === 36008 &&
      err.fbtraceId === "FbTraceTest123" &&
      Boolean(err.cause?.issues?.oauth),
  );
  assert.equal(integrations.get("owner_oauth").lastErrorCode, "100:36008");
  assert.equal(
    JSON.stringify(auditLogs).includes("meta_app_secret_test"),
    false,
  );

  // 15d. Fallback via /debug_token recovers WABA ID when postMessage wabaId/phoneNumberId are absent
  const sFallback = await startEmbeddedSignup(owner, deps);
  const conn = await completeEmbeddedSignup(
    { code: "sdk_code_1", state: sFallback.state },
    owner,
    "127.0.0.1",
    { ...deps, fetchImpl, apiVersion: "v27.0" },
  );
  assert.equal(conn.connected, true);
  assert.equal(conn.wabaId, "waba_recovered_1");
  assert.equal(conn.phoneNumberId, "999000999");
  const debugCall = calls.find((c) => c.url.includes("/debug_token"));
  assert.ok(debugCall);
  assert.equal(debugCall.url.includes("meta_app_secret_test"), false);
  assert.equal(
    debugCall.headers.Authorization,
    "Bearer meta_app_id_test|meta_app_secret_test",
  );
});
