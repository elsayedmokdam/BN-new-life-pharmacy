import test from "node:test";
import assert from "node:assert/strict";
import {
  TRANSACTION_STATUS_TYPES,
  transactionStatusQuerySchema,
} from "../src/schema/transaction/transaction.schema.js";
import { buildTransactionStatusDescriptor } from "../src/modules/transaction/transaction.service.js";

const OWNER_ID = "64b64c4f5f1b2c0012345600";
const USER_ID = "64b64c4f5f1b2c0012345601";

test("transactionStatusQuerySchema accepts all supported idempotent transaction types and rejects invalid inputs", () => {
  const schema = transactionStatusQuerySchema("en");

  for (const type of TRANSACTION_STATUS_TYPES) {
    const res = schema.safeParse({
      query: { type, idempotencyKey: `tx-${type}-123456` },
      headers: {},
    });
    assert.equal(res.success, true, `Expected ${type} to pass schema validation`);
  }

  const badType = schema.safeParse({
    query: { type: "unknown_type", idempotencyKey: "pos-123456" },
    headers: {},
  });
  assert.equal(badType.success, false);

  const shortKey = schema.safeParse({
    query: { type: "sale", idempotencyKey: "ab" },
    headers: {},
  });
  assert.equal(shortKey.success, false);
});

test("buildTransactionStatusDescriptor enforces strict tenant (ownerId) and actor scoping for every transaction type", () => {
  const user = { _id: USER_ID, ownerId: OWNER_ID };

  const saleDesc = buildTransactionStatusDescriptor({
    type: "sale",
    idempotencyKey: "pos-abc-1234",
    user,
  });
  assert.deepEqual(saleDesc.filter, {
    ownerId: OWNER_ID,
    cashierId: USER_ID,
    idempotencyKey: "pos-abc-1234",
  });
  assert.equal(saleDesc.referenceField, "invoiceNumber");

  const purchaseDesc = buildTransactionStatusDescriptor({
    type: "purchase",
    idempotencyKey: "pur-abc-1234",
    user,
  });
  assert.deepEqual(purchaseDesc.filter, {
    ownerId: OWNER_ID,
    createdBy: USER_ID,
    idempotencyKey: "pur-abc-1234",
  });

  const salesRetDesc = buildTransactionStatusDescriptor({
    type: "sales_return",
    idempotencyKey: "ret-abc-1234",
    user,
  });
  assert.deepEqual(salesRetDesc.filter, {
    ownerId: OWNER_ID,
    processedBy: USER_ID,
    idempotencyKey: "ret-abc-1234",
  });
  assert.equal(salesRetDesc.referenceField, "returnNumber");

  const colDesc = buildTransactionStatusDescriptor({
    type: "customer_collection",
    idempotencyKey: "col-abc-1234",
    user,
  });
  assert.deepEqual(colDesc.filter, {
    ownerId: OWNER_ID,
    recordedBy: USER_ID,
    idempotencyKey: "col-abc-1234",
  });

  const dcDesc = buildTransactionStatusDescriptor({
    type: "daily_closing",
    idempotencyKey: "dc-abc-1234",
    user,
  });
  assert.deepEqual(dcDesc.filter, {
    ownerId: OWNER_ID,
    closedBy: USER_ID,
    idempotencyKey: "dc-abc-1234",
  });

  const hoDesc = buildTransactionStatusDescriptor({
    type: "shift_handover",
    idempotencyKey: "ho-abc-1234",
    user,
  });
  assert.deepEqual(hoDesc.filter, {
    ownerId: OWNER_ID,
    employeeId: USER_ID,
    idempotencyKey: "ho-abc-1234",
  });
});
