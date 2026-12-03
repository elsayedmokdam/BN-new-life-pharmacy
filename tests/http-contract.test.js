import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { createApp } from "../src/app.js";

const app = createApp();

test("HTTP contract: health endpoint declares manual_multi_method policy with no external gateways", async () => {
  const res = await request(app).get("/health");
  assert.equal(res.status, 200);
  assert.equal(res.body.data.ok, true);
  assert.equal(res.body.data.service, "BN-new-life-pharmacy");
  assert.equal(res.body.data.paymentPolicy, "manual_multi_method");
  assert.deepEqual(res.body.data.supportedPaymentMethods, [
    "cash",
    "wallet",
    "bank_transfer",
    "visa",
  ]);
  assert.equal(res.body.data.externalGateways, false);
});

test("HTTP contract: unknown routes return standardized 404 JSON envelope", async () => {
  const res = await request(app).get("/non-existent-route");
  assert.equal(res.status, 404);
  assert.equal(res.body.status, 404);
  assert.equal(res.body.message, "Route not found");
});

test("HTTP contract: all protected endpoints reject unauthenticated requests with 401", async () => {
  const routes = [
    ["get", "/auth/me"],
    ["get", "/owners"],
    ["get", "/subscriptions"],
    ["get", "/branches"],
    ["get", "/staff"],
    ["get", "/staff/permissions/catalog"],
    ["get", "/medicines"],
    ["get", "/catalog"],
    ["post", "/catalog/scan"],
    ["post", "/catalog/confirm-link"],
    ["get", "/medicines/barcode/4006381333931"],
    ["post", "/medicines/scan-barcode"],
    ["get", "/barcodes/search?q=6223"],
    ["post", "/barcodes/parse"],
    ["get", "/inventory"],
    ["get", "/inventory/transfers"],
    ["get", "/customers"],
    ["get", "/purchases"],
    ["get", "/purchases/returns"],
    ["post", "/purchases/returns/verify"],
    ["get", "/purchases/supplier-credits"],
    ["get", "/sales"],
    ["get", "/sales/returns/search"],
    ["post", "/sales/returns/verify"],
    ["get", "/sales/returns/inspections"],
    ["get", "/daily-closing"],
    ["get", "/daily-closing/preview"],
    ["post", "/sales/pos/scan"],
    ["post", "/sales/pos/identify-image"],
    ["post", "/pos/scan"],
    ["post", "/pos/identify-image"],
    ["get", "/shifts/handovers"],
    ["get", "/expenses"],
    ["get", "/reports/profit"],
    ["get", "/dashboard/owner"],
    ["get", "/dashboard/admin"],
    ["get", "/activity-logs"],
    ["get", "/notifications"],
    ["get", "/transactions/status?type=sale&idempotencyKey=pos-test-1234"],
  ];
  for (const [method, path] of routes) {
    const res = await request(app)[method](path);
    assert.equal(res.status, 401, `${method.toUpperCase()} ${path} must return 401`);
  }
});

test("HTTP contract: bilingual Zod validation (Accept-Language: 0=EN, 1=AR)", async () => {
  const en = await request(app)
    .post("/auth/login")
    .set("Accept-Language", "0")
    .send({ email: "not-an-email", password: "" });
  assert.equal(en.status, 400);
  assert.ok(en.body.issues.some((m) => /valid email/i.test(m)));

  const ar = await request(app)
    .post("/auth/login")
    .set("Accept-Language", "1")
    .send({ email: "not-an-email", password: "" });
  assert.equal(ar.status, 400);
  assert.ok(ar.body.issues.some((m) => /البريد الإلكتروني/.test(m)));
});
