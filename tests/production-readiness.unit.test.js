import { describe, it } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import request from "supertest";
import { createApp } from "../src/app.js";
import {
  PaymentMethodEnum,
  RoleEnum,
} from "../src/common/enum/index.js";
import { compare, hash } from "../src/common/security/index.js";
import { ExpenseModel, SessionModel, UserModel } from "../src/DB/models/index.js";
import { resolvePrivateFilePath } from "../src/middleware/uploadFiles.middleware.js";
import {
  exchangeEmbeddedSignupCode,
  MetaWhatsAppApiError,
} from "../src/modules/whatsapp/whatsapp.metaClient.js";

describe("Production Readiness — Security, Finance & Resilience Regressions", () => {
  it("1. blocks NoSQL $-operator query keys globally with HTTP 400", async () => {
    const app = createApp();
    const res = await request(app).get(
      "/platform-services/public?category[$ne]=nonexistent",
    );
    assert.equal(res.status, 400);
    assert.equal(res.body?.code, "INVALID_QUERY_OPERATOR");
  });

  it("2. restricts POST /catalog/import strictly to SUPER_ADMIN (rejects OWNER with 403)", async (t) => {
    const ownerId = new mongoose.Types.ObjectId();
    const sessionId = new mongoose.Types.ObjectId();

    t.mock.method(SessionModel, "findOne", () => ({
      lean: async () => ({
        _id: sessionId,
        userId: ownerId,
        lastActivityAt: new Date(),
        expiresAt: new Date(Date.now() + 3600_000),
      }),
    }));
    t.mock.method(SessionModel, "updateOne", async () => ({ modifiedCount: 1 }));
    t.mock.method(UserModel, "findById", () => ({
      lean: async () => ({
        _id: ownerId,
        ownerId,
        role: RoleEnum.OWNER,
        status: "active",
        name: "Test Owner",
        email: "owner@example.com",
      }),
    }));

    const app = createApp();
    const res = await request(app)
      .post("/catalog/import")
      .set("Authorization", "Bearer test-owner-session-token")
      .send({ items: [] });

    assert.equal(res.status, 403);
  });

  it("3. resolvePrivateFilePath rejects directory traversal attempts", () => {
    assert.throws(
      () => resolvePrivateFilePath("../../etc/passwd"),
      /Invalid storage file path/i,
    );
    assert.throws(
      () => resolvePrivateFilePath("tenant/../../../secret.txt"),
      /Invalid storage file path/i,
    );
  });

  it("4. ExpenseModel accepts non-cash payment methods (bank_transfer, wallet, visa) for payroll payouts", async () => {
    const ownerId = new mongoose.Types.ObjectId();
    const branchId = new mongoose.Types.ObjectId();
    const categoryId = new mongoose.Types.ObjectId();
    const userId = new mongoose.Types.ObjectId();

    for (const method of [
      PaymentMethodEnum.CASH,
      PaymentMethodEnum.BANK_TRANSFER,
      PaymentMethodEnum.WALLET,
      PaymentMethodEnum.VISA,
    ]) {
      const doc = new ExpenseModel({
        ownerId,
        branchId,
        categoryId,
        description: `Payroll via ${method}`,
        amountMinor: 50_000,
        paymentMethod: method,
        expenseDate: new Date(),
        createdBy: userId,
      });
      await assert.doesNotReject(() => doc.validate());
    }
  });

  it("5. password compare() works reliably with positional (plaintext, hash) arguments", async () => {
    const digest = await hash("StrongPass#2026");
    assert.equal(await compare("StrongPass#2026", digest), true);
    assert.equal(await compare("WrongPass#2026", digest), false);
  });

  it("6. Meta Graph API client maps AbortError timeouts to MetaWhatsAppApiError(META_API_TIMEOUT)", async () => {
    const prevFlag = process.env.WHATSAPP_ENABLED;
    process.env.WHATSAPP_ENABLED = "true";
    const abortingFetch = async () => {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    };

    try {
      await assert.rejects(
        () =>
          exchangeEmbeddedSignupCode({
            code: "dummy-code",
            appId: "1234567890",
            appSecret: "super-secret-for-test",
            fetchImpl: abortingFetch,
          }),
        (err) => {
          assert.ok(err instanceof MetaWhatsAppApiError);
          assert.equal(err.errorCode, "META_API_TIMEOUT");
          assert.equal(err.httpStatus, 504);
          return true;
        },
      );
    } finally {
      if (prevFlag === undefined) delete process.env.WHATSAPP_ENABLED;
      else process.env.WHATSAPP_ENABLED = prevFlag;
    }
  });
});
