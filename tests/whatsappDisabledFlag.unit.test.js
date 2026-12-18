import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import { isWhatsappEnabled } from "../src/config.js";
import {
  exchangeEmbeddedSignupCode,
  sendMetaCloudApiMessage,
} from "../src/modules/whatsapp/whatsapp.metaClient.js";
import { sendWhatsAppMessage } from "../src/modules/whatsapp/whatsapp.provider.js";
import {
  dispatchDeliveryWhatsappNotification,
  dispatchPlatformSubscriptionWhatsappAlert,
  dispatchSalesInvoiceWhatsappNotification,
  sendDeadStockDigest,
  sendTestWhatsApp,
} from "../src/modules/whatsapp/whatsapp.service.js";
import { buildEligibleWorkspaceCatalog } from "../src/modules/settings/workspaceVisibility.service.js";
import { hashSessionToken } from "../src/common/security/index.js";
import { RoleEnum, UserStatusEnum } from "../src/common/enum/index.js";
import {
  NotificationSettingModel,
  SessionModel,
  UserModel,
} from "../src/DB/models/index.js";

const app = createApp();

let savedFlag;
beforeEach(() => {
  savedFlag = process.env.WHATSAPP_ENABLED;
  delete process.env.WHATSAPP_ENABLED;
});

afterEach(() => {
  if (savedFlag === undefined) delete process.env.WHATSAPP_ENABLED;
  else process.env.WHATSAPP_ENABLED = savedFlag;
});

test("WHATSAPP_ENABLED defaults safely to false and only activates when explicitly 'true'", () => {
  assert.equal(isWhatsappEnabled(), false);

  process.env.WHATSAPP_ENABLED = "false";
  assert.equal(isWhatsappEnabled(), false);

  process.env.WHATSAPP_ENABLED = "0";
  assert.equal(isWhatsappEnabled(), false);

  process.env.WHATSAPP_ENABLED = "true";
  assert.equal(isWhatsappEnabled(), true);
});

test("Meta Cloud API client blocks all outbound HTTP requests when WhatsApp is disabled", async () => {
  let fetchCalled = false;
  const spyFetch = async () => {
    fetchCalled = true;
    throw new Error("Should never perform outbound HTTP when disabled");
  };

  await assert.rejects(
    () =>
      sendMetaCloudApiMessage({
        phoneNumberId: "12345",
        accessToken: "fake_token",
        to: "+201001234567",
        body: "Test",
        fetchImpl: spyFetch,
      }),
    (err) => err?.cause?.status === 503 && err?.cause?.code === "WHATSAPP_TEMPORARILY_DISABLED",
  );

  await assert.rejects(
    () =>
      exchangeEmbeddedSignupCode({
        code: "oauth_code",
        appId: "app_1",
        appSecret: "secret_1",
        fetchImpl: spyFetch,
      }),
    (err) => err?.cause?.status === 503 && err?.cause?.code === "WHATSAPP_TEMPORARILY_DISABLED",
  );

  assert.equal(fetchCalled, false);
});

test("WhatsApp provider & event dispatchers short-circuit cleanly with zero Meta calls or DB lookups", async () => {
  let fetchCalled = false;
  const spyFetch = async () => {
    fetchCalled = true;
    throw new Error("Should never execute fetch");
  };
  const poisonedModel = {
    findOne() {
      throw new Error("Should never query DB when WhatsApp is disabled");
    },
  };

  const tenantRes = await sendWhatsAppMessage({
    mode: "tenant",
    ownerId: new mongoose.Types.ObjectId(),
    to: "+201001112222",
    body: "Invoice #1",
    eventType: "sales_invoice",
    deps: { fetchImpl: spyFetch, integrationModel: poisonedModel },
  });
  assert.equal(tenantRes.delivered, false);
  assert.equal(tenantRes.skipped, true);
  assert.equal(tenantRes.disabled, true);
  assert.equal(tenantRes.reason, "WHATSAPP_TEMPORARILY_DISABLED");

  const platformRes = await sendWhatsAppMessage({
    mode: "platform",
    to: "+201001112222",
    body: "Subscription alert",
    eventType: "subscription_alert",
    deps: { fetchImpl: spyFetch },
  });
  assert.equal(platformRes.delivered, false);
  assert.equal(platformRes.disabled, true);

  assert.equal(
    await dispatchSalesInvoiceWhatsappNotification({
      ownerId: new mongoose.Types.ObjectId(),
      invoice: { _id: new mongoose.Types.ObjectId() },
    }),
    null,
  );
  assert.equal(
    await dispatchDeliveryWhatsappNotification({
      ownerId: new mongoose.Types.ObjectId(),
      delivery: { _id: new mongoose.Types.ObjectId() },
    }),
    null,
  );
  assert.equal(
    await dispatchPlatformSubscriptionWhatsappAlert({
      ownerId: new mongoose.Types.ObjectId(),
      message: "Alert",
    }),
    null,
  );

  await assert.rejects(
    () => sendTestWhatsApp(new mongoose.Types.ObjectId(), {}),
    (err) => err?.cause?.status === 503 && err?.cause?.code === "WHATSAPP_TEMPORARILY_DISABLED",
  );
  await assert.rejects(
    () => sendDeadStockDigest(new mongoose.Types.ObjectId()),
    (err) => err?.cause?.status === 503 && err?.cause?.code === "WHATSAPP_TEMPORARILY_DISABLED",
  );

  assert.equal(fetchCalled, false);
});

test("Workspace catalog hides whatsappIntegration while disabled and restores it when re-enabled", () => {
  const disabledCatalog = buildEligibleWorkspaceCatalog({
    subscriptionFeatures: { whatsapp: true, ocr: true },
  });
  assert.equal(
    disabledCatalog.navSections.some((item) => item.key === "whatsappIntegration"),
    false,
  );

  process.env.WHATSAPP_ENABLED = "true";
  const enabledCatalog = buildEligibleWorkspaceCatalog({
    subscriptionFeatures: { whatsapp: true, ocr: true },
  });
  assert.equal(
    enabledCatalog.navSections.some((item) => item.key === "whatsappIntegration"),
    true,
  );
});

test("HTTP /whatsapp endpoints return 503 while disabled, webhook acks cleanly, and /whatsapp/settings stays active for in-app notifications", async () => {
  const ownerId = new mongoose.Types.ObjectId();
  const adminId = new mongoose.Types.ObjectId();
  const ownerToken = "test-owner-session-token-wa-disabled";
  const adminToken = "test-admin-session-token-wa-disabled";
  const ownerTokenHash = hashSessionToken(ownerToken);
  const adminTokenHash = hashSessionToken(adminToken);

  const ownerDoc = new UserModel({
    _id: ownerId,
    fullName: "Test Owner",
    email: "owner-wa-flag@example.com",
    passwordHash: "hashed",
    role: RoleEnum.OWNER,
    ownerId,
    status: UserStatusEnum.ACTIVE,
    tokenVersion: 0,
  });
  const adminDoc = new UserModel({
    _id: adminId,
    fullName: "Super Admin",
    email: "admin-wa-flag@example.com",
    passwordHash: "hashed",
    role: RoleEnum.SUPER_ADMIN,
    status: UserStatusEnum.ACTIVE,
    tokenVersion: 0,
  });

  const origSessionFindOne = SessionModel.findOne;
  const origSessionUpdateOne = SessionModel.updateOne;
  const origUserFindById = UserModel.findById;
  const origNotifFindOne = NotificationSettingModel.findOne;
  const origNotifCreate = NotificationSettingModel.create;

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 60 * 60_000);

  SessionModel.findOne = (filter) => ({
    lean: async () => {
      if (filter?.sessionTokenHash === ownerTokenHash) {
        return {
          _id: new mongoose.Types.ObjectId(),
          userId: ownerId,
          sessionTokenHash: ownerTokenHash,
          lastActivityAt: now,
          expiresAt,
        };
      }
      if (filter?.sessionTokenHash === adminTokenHash) {
        return {
          _id: new mongoose.Types.ObjectId(),
          userId: adminId,
          sessionTokenHash: adminTokenHash,
          lastActivityAt: now,
          expiresAt,
        };
      }
      return null;
    },
  });
  SessionModel.updateOne = async () => ({ acknowledged: true });
  UserModel.findById = (id) => ({
    lean: async () => {
      if (String(id) === String(ownerId)) return ownerDoc.toObject();
      if (String(id) === String(adminId)) return adminDoc.toObject();
      return null;
    },
    select: () => ({
      lean: async () => {
        if (String(id) === String(ownerId)) return ownerDoc.toObject();
        if (String(id) === String(adminId)) return adminDoc.toObject();
        return null;
      },
    }),
  });
  NotificationSettingModel.findOne = () => ({
    lean: async () => ({
      ownerId,
      inAppEnabled: true,
      lowStockAlerts: true,
      expiryAlerts: true,
      whatsappEnabled: false,
    }),
  });
  NotificationSettingModel.create = async (doc) => doc;

  try {
    // 1. Meta webhook GET challenge returns 503
    const webhookGet = await request(app).get(
      "/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=test&hub.challenge=123",
    );
    assert.equal(webhookGet.status, 503);
    assert.equal(webhookGet.body.code, "WHATSAPP_TEMPORARILY_DISABLED");

    // 2. Meta webhook POST acknowledges 200 without processing (prevents retry storms)
    const webhookPost = await request(app)
      .post("/whatsapp/webhook")
      .send({ object: "whatsapp_business_account", entry: [] });
    assert.equal(webhookPost.status, 200);
    assert.equal(webhookPost.body.received, false);
    assert.equal(webhookPost.body.disabled, true);
    assert.equal(webhookPost.body.code, "WHATSAPP_TEMPORARILY_DISABLED");

    // 3. Owner WhatsApp connection / embedded signup / test / dead-stock routes return 503
    for (const [method, path] of [
      ["get", "/whatsapp/connection"],
      ["post", "/whatsapp/embedded-signup/start"],
      ["post", "/whatsapp/test"],
      ["post", "/whatsapp/send-dead-stock-now"],
    ]) {
      const res = await request(app)
        [method](path)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({});
      assert.equal(res.status, 503, `Expected 503 on ${method.toUpperCase()} ${path}`);
      assert.equal(res.body.code, "WHATSAPP_TEMPORARILY_DISABLED");
    }

    // 4. Super Admin overview returns 503
    const adminRes = await request(app)
      .get("/whatsapp/admin/overview")
      .set("Authorization", `Bearer ${adminToken}`);
    assert.equal(adminRes.status, 503);
    assert.equal(adminRes.body.code, "WHATSAPP_TEMPORARILY_DISABLED");

    // 5. /whatsapp/settings stays active (200) so Owner In-App Notification settings keep working
    const settingsRes = await request(app)
      .get("/whatsapp/settings")
      .set("Authorization", `Bearer ${ownerToken}`);
    assert.equal(settingsRes.status, 200);
    assert.equal(settingsRes.body.data.inAppEnabled, true);
  } finally {
    SessionModel.findOne = origSessionFindOne;
    SessionModel.updateOne = origSessionUpdateOne;
    UserModel.findById = origUserFindById;
    NotificationSettingModel.findOne = origNotifFindOne;
    NotificationSettingModel.create = origNotifCreate;
  }
});
