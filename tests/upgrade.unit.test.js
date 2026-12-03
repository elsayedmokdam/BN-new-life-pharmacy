import test from "node:test";
import assert from "node:assert/strict";
import { normalizePhoneNumber } from "../src/modules/customer/phone.util.js";
import {
  computeInvoiceDiscount,
  evaluateDiscountAuthorization,
} from "../src/modules/sale/discount.calc.js";
import {
  BOOLEAN_PERMISSION_KEYS,
  PERMISSION_CATEGORIES,
  buildMongoosePermissionFields,
} from "../src/common/permissions.catalog.js";
import { buildLowStockAlertKey } from "../src/common/services/notification.service.js";
import { requireAnyPermission } from "../src/middleware/authorization.middleware.js";
import { RoleEnum } from "../src/common/enum/index.js";
import { createPurchaseSchema } from "../src/schema/purchase/purchase.schema.js";

test("phone normalization: Egyptian mobile & international formats normalize consistently", () => {
  assert.equal(normalizePhoneNumber("01012345678"), "+201012345678");
  assert.equal(normalizePhoneNumber("+20 101-234-5678"), "+201012345678");
  assert.equal(normalizePhoneNumber("00201012345678"), "+201012345678");
  assert.equal(normalizePhoneNumber("201012345678"), "+201012345678");
  assert.equal(normalizePhoneNumber("+966 50 123 4567"), "+966501234567");
});

test("invoice discount calculation: supports percentage (bps), fixed amount, and legacy amount", () => {
  const pct = computeInvoiceDiscount({
    netAfterLineDiscountsMinor: 25000, // 250.00 EGP
    invoiceDiscountType: "percent",
    invoiceDiscountValue: 1000, // 10.00%
  });
  assert.equal(pct.invoiceDiscountType, "percent");
  assert.equal(pct.invoiceDiscountValue, 1000);
  assert.equal(pct.invoiceDiscountAmountMinor, 2500);

  const fixed = computeInvoiceDiscount({
    netAfterLineDiscountsMinor: 25000,
    invoiceDiscountType: "amount",
    invoiceDiscountValue: 1500,
  });
  assert.equal(fixed.invoiceDiscountAmountMinor, 1500);

  const legacy = computeInvoiceDiscount({
    netAfterLineDiscountsMinor: 25000,
    invoiceDiscountMinor: 500,
  });
  assert.equal(legacy.invoiceDiscountAmountMinor, 500);
});

test("discount authorization: enforces staff caps and flags supervisor override requirement", () => {
  const owner = { role: RoleEnum.OWNER };
  assert.equal(
    evaluateDiscountAuthorization({
      user: owner,
      totalDiscountMinor: 15000,
      subtotalMinor: 20000,
      defaultMaxDiscountBps: 1000,
    }).authorized,
    true,
  );

  const staffOk = {
    role: RoleEnum.STAFF,
    permissions: { canApplyDiscounts: true, maxDiscountBps: 500 },
  };
  const within = evaluateDiscountAuthorization({
    user: staffOk,
    totalDiscountMinor: 1000, // 5% of 20000
    subtotalMinor: 20000,
    defaultMaxDiscountBps: 1000,
  });
  assert.equal(within.authorized, true);
  assert.equal(within.requiresSupervisor, false);

  const exceeded = evaluateDiscountAuthorization({
    user: staffOk,
    totalDiscountMinor: 2000, // 10% > 5% staff cap
    subtotalMinor: 20000,
    defaultMaxDiscountBps: 1000,
  });
  assert.equal(exceeded.authorized, false);
  assert.equal(exceeded.requiresSupervisor, true);

  const noPerm = {
    role: RoleEnum.STAFF,
    permissions: { canApplyDiscounts: false, maxDiscountBps: 0 },
  };
  const denied = evaluateDiscountAuthorization({
    user: noPerm,
    totalDiscountMinor: 100,
    subtotalMinor: 20000,
    defaultMaxDiscountBps: 1000,
  });
  assert.equal(denied.authorized, false);
  assert.equal(denied.requiresSupervisor, true);
});

test("8-category granular permission catalog preserves all 6 legacy keys", () => {
  assert.equal(PERMISSION_CATEGORIES.length, 8);
  const fields = buildMongoosePermissionFields();
  for (const legacy of [
    "canProcessReturns",
    "canApplyDiscounts",
    "maxDiscountBps",
    "canApprovePurchases",
    "canRecordDrawerExpenses",
    "canPerformStockAdjustments",
  ]) {
    assert.ok(fields[legacy], `Legacy permission key '${legacy}' must exist`);
  }
  assert.ok(BOOLEAN_PERMISSION_KEYS.includes("canApproveTransfers"));
  assert.ok(BOOLEAN_PERMISSION_KEYS.includes("canApproveDiscounts"));
});

test("requireAnyPermission middleware: allows owner, allows authorized staff, blocks unauthorized staff", () => {
  const mw = requireAnyPermission("canApproveTransfers", "canManageTransfers");

  let nextCalled = false;
  mw({ user: { role: RoleEnum.OWNER } }, {}, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);

  nextCalled = false;
  mw(
    {
      user: {
        role: RoleEnum.STAFF,
        permissions: { canApproveTransfers: true },
      },
    },
    {},
    () => {
      nextCalled = true;
    },
  );
  assert.equal(nextCalled, true);

  assert.throws(
    () =>
      mw(
        {
          user: {
            role: RoleEnum.STAFF,
            permissions: { canApproveTransfers: false },
          },
        },
        {},
        () => {},
      ),
    /permission/i,
  );
});

test("low-stock deduplication key is deterministic per branch & medicine", () => {
  const k1 = buildLowStockAlertKey("branchA", "med1");
  const k2 = buildLowStockAlertKey("branchA", "med1");
  const k3 = buildLowStockAlertKey("branchB", "med1");
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
});

test("createPurchaseSchema: rejects missing, fake, or barcode-as-medicineId and accepts persisted ObjectIds", () => {
  const schema = createPurchaseSchema("0");
  const validBase = {
    headers: { "accept-language": "0" },
    body: {
      branchId: "507f1f77bcf86cd799439011",
      supplierId: "507f1f77bcf86cd799439012",
      invoiceDate: "2026-12-02",
      items: [
        {
          medicineId: "507f1f77bcf86cd799439013",
          quantity: 10,
          unitPurchasePriceMinor: 5000,
          batchNumber: "B-100",
          expiryDate: "2028-01-01",
        },
      ],
    },
  };

  assert.equal(schema.safeParse(validBase).success, true);

  for (const badId of ["", "6221010101018", "temp-med-1", undefined]) {
    const res = schema.safeParse({
      ...validBase,
      body: {
        ...validBase.body,
        items: [{ ...validBase.body.items[0], medicineId: badId }],
      },
    });
    assert.equal(
      res.success,
      false,
      `Expected medicineId=${JSON.stringify(badId)} to be rejected`,
    );
  }
});
