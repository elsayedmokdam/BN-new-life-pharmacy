import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import request from "supertest";
import { createApp } from "../src/app.js";
import {
  BatchStatusEnum,
  BranchStatusEnum,
  PaymentMethodEnum,
  ReturnConditionEnum,
  RoleEnum,
  SaleInvoiceTypeEnum,
  SaleStatusEnum,
  ShiftStatusEnum,
} from "../src/common/enum/index.js";
import {
  ActivityLogModel,
  CashTransactionModel,
  CounterModel,
  MedicineCatalogModel,
  MedicineModel,
  NotificationModel,
  PharmacyModel,
  PharmacyStockModel,
  SalePaymentModel,
  SalesInvoiceItemModel,
  SalesInvoiceModel,
  SalesReturnItemModel,
  SalesReturnModel,
  SessionModel,
  SettingModel,
  ShiftModel,
  StockBatchModel,
  StockMovementModel,
  SubscriptionModel,
  TenantMedicineSettingModel,
  UserModel,
} from "../src/DB/models/index.js";
import { assembleProfitMetrics } from "../src/modules/accounting/profit.service.js";
import {
  buildOutOfStockItemKey,
  computeOutOfStockReturnSplit,
  computeSplitLineCogs,
  resolveReliableBaseUnitCost,
} from "../src/modules/sale/outOfStock.calc.js";
import { createReturn, createSale } from "../src/modules/sale/sale.service.js";
import { serializeSale } from "../src/modules/sale/sale.serializer.js";

const oid = () => new mongoose.Types.ObjectId();

const matchesFilter = (rec, filter = {}) => {
  for (const [k, cond] of Object.entries(filter)) {
    if (k === "$or" && Array.isArray(cond)) {
      if (!cond.some((branch) => matchesFilter(rec, branch))) return false;
      continue;
    }
    const val = rec[k];
    if (
      cond &&
      typeof cond === "object" &&
      !(cond instanceof mongoose.Types.ObjectId) &&
      !(cond instanceof Date)
    ) {
      if ("$in" in cond) {
        if (!cond.$in.map(String).includes(String(val))) return false;
      }
      if ("$ne" in cond) {
        if (String(val) === String(cond.$ne)) return false;
      }
      if ("$gte" in cond && !(val >= cond.$gte)) return false;
      if ("$gt" in cond && !(val > cond.$gt)) return false;
      if ("$lte" in cond && !(val <= cond.$lte)) return false;
      if ("$lt" in cond && !(val < cond.$lt)) return false;
    } else if (cond === null) {
      if (val !== null && val !== undefined) return false;
    } else if (String(val) !== String(cond)) {
      return false;
    }
  }
  return true;
};

const makeQuery = (resolver) => {
  const q = {
    session() {
      return q;
    },
    select() {
      return q;
    },
    populate() {
      return q;
    },
    sort() {
      return q;
    },
    lean() {
      return q;
    },
    then(onFulfilled, onRejected) {
      return Promise.resolve().then(resolver).then(onFulfilled, onRejected);
    },
    catch(onRejected) {
      return q.then(undefined, onRejected);
    },
  };
  return q;
};

const deepClone = (val) => {
  if (val instanceof mongoose.Types.ObjectId) return new mongoose.Types.ObjectId(val);
  if (val instanceof Date) return new Date(val.getTime());
  if (Array.isArray(val)) return val.map(deepClone);
  if (val && typeof val === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (typeof v !== "function") out[k] = deepClone(v);
    }
    return out;
  }
  return val;
};

const createSaleHarness = () => {
  const restores = [];
  const patch = (obj, key, fn) => {
    const orig = obj[key];
    obj[key] = fn;
    restores.push(() => {
      obj[key] = orig;
    });
  };

  const db = {
    pharmacies: [],
    shifts: [],
    medicines: [],
    medicineCatalog: [],
    pharmacyStocks: [],
    stockBatches: [],
    tenantMedicineSettings: [],
    settings: [],
    salesInvoices: [],
    salesInvoiceItems: [],
    salesReturns: [],
    salesReturnItems: [],
    salePayments: [],
    cashTransactions: [],
    stockMovements: [],
    activityLogs: [],
    counters: new Map(),
  };

  const snap = () => {
    const out = {};
    for (const [k, v] of Object.entries(db)) {
      out[k] = v instanceof Map ? new Map(v) : deepClone(v);
    }
    return out;
  };
  const restoreSnap = (s) => {
    for (const [k, v] of Object.entries(s)) db[k] = v;
  };

  patch(mongoose.connection, "transaction", async (fn) => {
    const before = snap();
    const session = { id: oid().toString() };
    try {
      return await fn(session);
    } catch (err) {
      restoreSnap(before);
      throw err;
    }
  });

  const makeLive = (col, rec) => {
    const proxy = Object.assign({}, rec, {
      save: async () => {
        const idx = db[col].findIndex((r) => String(r._id) === String(proxy._id));
        const plain = deepClone(proxy);
        if (idx >= 0) db[col][idx] = plain;
        else db[col].push(plain);
        return proxy;
      },
      toObject: () => deepClone(proxy),
    });
    return proxy;
  };

  patch(CounterModel, "findOneAndUpdate", (filter) =>
    makeQuery(() => {
      const next = (db.counters.get(filter._id) ?? 0) + 1;
      db.counters.set(filter._id, next);
      return { _id: filter._id, seq: next };
    }),
  );

  patch(SubscriptionModel, "findOne", () =>
    makeQuery(() => ({
      status: "active",
      expiresAt: new Date(Date.now() + 86_400_000),
      planSnapshot: { features: { inventoryForecasting: false } },
    })),
  );

  patch(SettingModel, "findOne", (f) =>
    makeQuery(() => db.settings.find((r) => matchesFilter(r, f)) ?? null),
  );

  patch(PharmacyModel, "findOne", (f) =>
    makeQuery(() => db.pharmacies.find((r) => matchesFilter(r, f)) ?? null),
  );

  patch(ShiftModel, "findOne", (f) =>
    makeQuery(() => {
      const r = db.shifts.find((x) => matchesFilter(x, f));
      return r ? makeLive("shifts", r) : null;
    }),
  );
  patch(ShiftModel, "updateOne", (f, u) =>
    makeQuery(() => {
      const r = db.shifts.find((x) => matchesFilter(x, f));
      if (r && u.$inc) {
        for (const [k, d] of Object.entries(u.$inc)) r[k] = (r[k] ?? 0) + d;
      }
      return { modifiedCount: r ? 1 : 0 };
    }),
  );

  patch(MedicineModel, "findOne", (f) =>
    makeQuery(() => db.medicines.find((r) => matchesFilter(r, f)) ?? null),
  );

  patch(MedicineCatalogModel, "findById", (id) =>
    makeQuery(
      () => db.medicineCatalog.find((r) => String(r._id) === String(id)) ?? null,
    ),
  );

  patch(TenantMedicineSettingModel, "findOne", (f) =>
    makeQuery(
      () => db.tenantMedicineSettings.find((r) => matchesFilter(r, f)) ?? null,
    ),
  );

  patch(PharmacyStockModel, "findOne", (f) =>
    makeQuery(() => {
      const r = db.pharmacyStocks.find((x) => matchesFilter(x, f));
      return r ? makeLive("pharmacyStocks", r) : null;
    }),
  );
  patch(PharmacyStockModel, "findOneAndUpdate", (f, u) =>
    makeQuery(() => {
      let r = db.pharmacyStocks.find((x) => matchesFilter(x, f));
      if (!r) {
        r = { _id: oid(), ...f, minStockThreshold: 5 };
        db.pharmacyStocks.push(r);
      }
      if (u.$set) Object.assign(r, u.$set);
      return deepClone(r);
    }),
  );

  patch(StockBatchModel, "find", (f) =>
    makeQuery(() =>
      db.stockBatches
        .filter((r) => matchesFilter(r, f))
        .sort((a, b) => new Date(a.expiryDate) - new Date(b.expiryDate)),
    ),
  );
  patch(StockBatchModel, "findOne", (f) =>
    makeQuery(() => db.stockBatches.find((r) => matchesFilter(r, f)) ?? null),
  );
  patch(StockBatchModel, "findOneAndUpdate", (f, u) =>
    makeQuery(() => {
      const r = db.stockBatches.find((x) => matchesFilter(x, f));
      if (!r) return null;
      if (u.$inc) {
        for (const [k, d] of Object.entries(u.$inc)) r[k] = (r[k] ?? 0) + d;
      }
      if (u.$set) Object.assign(r, u.$set);
      return deepClone(r);
    }),
  );
  patch(StockBatchModel, "aggregate", (pipeline = []) =>
    makeQuery(() => {
      const m = pipeline.find((s) => s.$match)?.$match ?? {};
      const matched = db.stockBatches.filter((r) => matchesFilter(r, m));
      if (!matched.length) return [];
      const totalQty = matched.reduce((s, b) => s + (b.remainingQuantity ?? 0), 0);
      const nearestExpiryDate = matched.reduce(
        (min, b) => (!min || b.expiryDate < min ? b.expiryDate : min),
        null,
      );
      return [{ _id: null, totalQty, nearestExpiryDate }];
    }),
  );

  patch(SalesInvoiceModel, "findOne", (f) =>
    makeQuery(() => db.salesInvoices.find((r) => matchesFilter(r, f)) ?? null),
  );
  patch(SalesInvoiceModel, "findById", (id) =>
    makeQuery(
      () => db.salesInvoices.find((r) => String(r._id) === String(id)) ?? null,
    ),
  );
  patch(SalesInvoiceModel, "create", async (docs) => {
    const list = Array.isArray(docs) ? docs : [docs];
    const created = list.map((d) => {
      const rec = { _id: d._id ?? oid(), createdAt: new Date(), ...d };
      db.salesInvoices.push(rec);
      return makeLive("salesInvoices", rec);
    });
    return Array.isArray(docs) ? created : created[0];
  });
  patch(SalesInvoiceModel, "updateOne", (f, u) =>
    makeQuery(() => {
      const r = db.salesInvoices.find((x) => matchesFilter(x, f));
      if (r) {
        if (u.$set) Object.assign(r, u.$set);
        if (u.$inc) {
          for (const [k, d] of Object.entries(u.$inc)) r[k] = (r[k] ?? 0) + d;
        }
      }
      return { modifiedCount: r ? 1 : 0 };
    }),
  );

  patch(SalesInvoiceItemModel, "create", async (docs) => {
    const list = Array.isArray(docs) ? docs : [docs];
    const created = list.map((d) => {
      const rec = {
        _id: d._id ?? oid(),
        returnedQuantity: 0,
        returnedFromStockQuantity: 0,
        ...d,
      };
      db.salesInvoiceItems.push(rec);
      return makeLive("salesInvoiceItems", rec);
    });
    return Array.isArray(docs) ? created : created[0];
  });
  patch(SalesInvoiceItemModel, "find", (f) =>
    makeQuery(() =>
      db.salesInvoiceItems
        .filter((r) => matchesFilter(r, f))
        .map((r) => makeLive("salesInvoiceItems", r)),
    ),
  );
  patch(SalesInvoiceItemModel, "findOne", (f) =>
    makeQuery(() => {
      const r = db.salesInvoiceItems.find((x) => matchesFilter(x, f));
      return r ? makeLive("salesInvoiceItems", r) : null;
    }),
  );

  patch(SalesReturnModel, "find", (f) =>
    makeQuery(() => db.salesReturns.filter((r) => matchesFilter(r, f))),
  );
  patch(SalesReturnModel, "findOne", (f) =>
    makeQuery(() => db.salesReturns.find((r) => matchesFilter(r, f)) ?? null),
  );
  patch(SalesReturnModel, "findById", (id) =>
    makeQuery(
      () => db.salesReturns.find((r) => String(r._id) === String(id)) ?? null,
    ),
  );
  patch(SalesReturnModel, "create", async (docs) => {
    const list = Array.isArray(docs) ? docs : [docs];
    const created = list.map((d) => {
      const rec = { _id: d._id ?? oid(), returnedAt: new Date(), ...d };
      db.salesReturns.push(rec);
      return makeLive("salesReturns", rec);
    });
    return Array.isArray(docs) ? created : created[0];
  });

  patch(SalesReturnItemModel, "create", async (docs) => {
    const list = Array.isArray(docs) ? docs : [docs];
    const created = list.map((d) => {
      const rec = { _id: d._id ?? oid(), ...d };
      db.salesReturnItems.push(rec);
      return rec;
    });
    return Array.isArray(docs) ? created : created[0];
  });
  patch(SalesReturnItemModel, "find", (f) =>
    makeQuery(() => db.salesReturnItems.filter((r) => matchesFilter(r, f))),
  );

  patch(SalePaymentModel, "create", async (docs) => {
    const list = Array.isArray(docs) ? docs : [docs];
    list.forEach((d) => db.salePayments.push({ _id: oid(), ...d }));
    return list;
  });

  patch(CashTransactionModel, "create", async (docs) => {
    const list = Array.isArray(docs) ? docs : [docs];
    list.forEach((d) => db.cashTransactions.push({ _id: oid(), ...d }));
    return list;
  });

  patch(StockMovementModel, "create", async (docs) => {
    const list = Array.isArray(docs) ? docs : [docs];
    list.forEach((d) => db.stockMovements.push({ _id: oid(), ...d }));
    return list;
  });

  patch(ActivityLogModel, "create", async (docs) => {
    const list = Array.isArray(docs) ? docs : [docs];
    list.forEach((d) => db.activityLogs.push({ _id: oid(), ...d }));
    return list;
  });

  patch(NotificationModel, "findOneAndUpdate", () => makeQuery(() => null));
  patch(NotificationModel, "create", async (doc) => doc);

  return {
    db,
    cleanup: () => {
      while (restores.length) restores.pop()();
    },
  };
};

let activeHarness = null;
afterEach(() => {
  if (activeHarness) {
    activeHarness.cleanup();
    activeHarness = null;
  }
});

describe("Owner-Only Confirmation for Out-of-Stock Sales", () => {
  it("1. pure cost & return-split calculators never treat retail price as cost and preserve exact accounting", () => {
    // Retail selling price exists, but NO verified purchase cost -> MUST return null (never 0, never retail!)
    const missing = resolveReliableBaseUnitCost({
      med: { defaultSellingPriceMinor: 10_000, defaultPurchasePriceMinor: 0 },
    });
    assert.equal(missing.unitCostMinor, null);
    assert.equal(missing.source, null);

    // Branch WAC takes priority over medicine default purchase cost
    const wac = resolveReliableBaseUnitCost({
      stock: { weightedAvgCostMinor: 6_500 },
      med: { defaultPurchasePriceMinor: 7_000 },
    });
    assert.deepEqual(wac, { unitCostMinor: 6_500, source: "branch_wac" });

    // Split COGS: 3 from stock @ 6000 + 2 shortage @ 7000 = 32000
    const split = computeSplitLineCogs({
      fulfilledQty: 3,
      stockWeightedAvgCostMinor: 6_000,
      shortageQty: 2,
      shortageUnitCostMinor: 7_000,
    });
    assert.equal(split.fulfilledCogsMinor, 18_000);
    assert.equal(split.shortageCogsMinor, 14_000);
    assert.equal(split.lineCogsMinor, 32_000);

    // Return split: returning all 5 from a 3-stocked + 2-shortage line restocks ONLY 3!
    const retSplit = computeOutOfStockReturnSplit({
      origQuantity: 5,
      origFulfilledFromStockQty: 3,
      origReturnedFromStockQty: 0,
      returnBaseUnits: 5,
      origUnitCostMinor: split.blendedUnitCostMinor,
      origFulfilledCogsMinor: split.fulfilledCogsMinor,
      origShortageQty: 2,
      origShortageUnitCostMinor: 7_000,
    });
    assert.equal(retSplit.restockableUnits, 3);
    assert.equal(retSplit.nonStockedReturnedUnits, 2);
    assert.equal(retSplit.totalReturnedCogsMinor, 32_000);
  });

  it("2. Owner sells with sufficient stock: existing workflow completes normally without confirmation", async () => {
    activeHarness = createSaleHarness();
    const { db } = activeHarness;
    const ownerId = oid();
    const branchId = oid();
    const medId = oid();
    const batchId = oid();
    const owner = { _id: ownerId, ownerId, role: RoleEnum.OWNER, assignedBranchIds: [] };

    db.pharmacies.push({ _id: branchId, ownerId, name: "Main", status: BranchStatusEnum.ACTIVE });
    db.shifts.push({ _id: oid(), ownerId, branchId, status: ShiftStatusEnum.OPEN });
    db.settings.push({ scope: "tenant", ownerId, timezone: "Africa/Cairo" });
    db.medicines.push({
      _id: medId,
      scope: "tenant",
      ownerId,
      brandName: "Panadol Extra",
      defaultSellingPriceMinor: 5_000,
      defaultPurchasePriceMinor: 3_500,
    });
    db.pharmacyStocks.push({
      _id: oid(),
      ownerId,
      branchId,
      medicineId: medId,
      availableQuantity: 10,
      weightedAvgCostMinor: 3_500,
      sellingPriceMinor: 5_000,
      minStockThreshold: 2,
    });
    db.stockBatches.push({
      _id: batchId,
      ownerId,
      branchId,
      medicineId: medId,
      batchNumber: "B-100",
      expiryDate: new Date(Date.now() + 180 * 86_400_000),
      remainingQuantity: 10,
      effectiveUnitCostMinor: 3_500,
      status: BatchStatusEnum.ACTIVE,
    });

    const { sale } = await createSale(
      {
        branchId: String(branchId),
        items: [{ medicineId: String(medId), quantity: 4 }],
        payments: [{ paymentMethod: PaymentMethodEnum.CASH, amountMinor: 20_000 }],
        invoiceType: SaleInvoiceTypeEnum.IMMEDIATE,
      },
      owner,
      "127.0.0.1",
    );

    assert.equal(sale.hasOutOfStockItems, false);
    assert.equal(sale.totalMinor, 20_000);
    assert.equal(sale.totalCogsMinor, 14_000);
    assert.equal(sale.grossProfitMinor, 6_000);
    assert.equal(db.stockBatches[0].remainingQuantity, 6);
    assert.equal(db.stockMovements.length, 1);
    assert.equal(db.stockMovements[0].quantityDelta, -4);
  });

  it("3. Owner partial stock (avail 3, req 5, shortage 2): unconfirmed aborts with zero side effects; confirmed deducts only 3, never goes negative, and returns restock only 3", async () => {
    activeHarness = createSaleHarness();
    const { db } = activeHarness;
    const ownerId = oid();
    const branchId = oid();
    const medId = oid();
    const batchId = oid();
    const owner = { _id: ownerId, ownerId, role: RoleEnum.OWNER, assignedBranchIds: [] };

    db.pharmacies.push({ _id: branchId, ownerId, name: "Main", status: BranchStatusEnum.ACTIVE });
    db.shifts.push({ _id: oid(), ownerId, branchId, status: ShiftStatusEnum.OPEN });
    db.settings.push({ scope: "tenant", ownerId, timezone: "Africa/Cairo", allowAnonymousReturns: true });
    db.medicines.push({
      _id: medId,
      scope: "tenant",
      ownerId,
      brandName: "Augmentin 1g",
      defaultSellingPriceMinor: 10_000,
      defaultPurchasePriceMinor: 7_000,
    });
    db.pharmacyStocks.push({
      _id: oid(),
      ownerId,
      branchId,
      medicineId: medId,
      availableQuantity: 3,
      weightedAvgCostMinor: 6_000,
      sellingPriceMinor: 10_000,
      minStockThreshold: 2,
    });
    db.stockBatches.push({
      _id: batchId,
      ownerId,
      branchId,
      medicineId: medId,
      batchNumber: "B-AUG-1",
      expiryDate: new Date(Date.now() + 180 * 86_400_000),
      remainingQuantity: 3,
      effectiveUnitCostMinor: 6_000,
      status: BatchStatusEnum.ACTIVE,
    });

    // Step A: Unconfirmed attempt -> 409 confirmation challenge & ZERO side effects (rollback!)
    let challenge = null;
    await assert.rejects(
      () =>
        createSale(
          {
            branchId: String(branchId),
            items: [{ medicineId: String(medId), quantity: 5 }],
            payments: [{ paymentMethod: PaymentMethodEnum.CASH, amountMinor: 50_000 }],
            invoiceType: SaleInvoiceTypeEnum.IMMEDIATE,
            idempotencyKey: "pos-partial-test-1",
          },
          owner,
          "127.0.0.1",
        ),
      (err) => {
        assert.equal(err.cause?.status, 409);
        assert.equal(err.cause?.issues?.code, "OUT_OF_STOCK_CONFIRMATION_REQUIRED");
        challenge = err.cause.issues;
        return true;
      },
    );

    assert.equal(challenge.shortages.length, 1);
    assert.equal(challenge.shortages[0].availableBaseQty, 3);
    assert.equal(challenge.shortages[0].requestedBaseQty, 5);
    assert.equal(challenge.shortages[0].shortageBaseQty, 2);
    assert.equal(challenge.shortages[0].reliableUnitCostMinor, 6_000);
    // Verify complete rollback on cancel / unconfirmed
    assert.equal(db.stockBatches[0].remainingQuantity, 3);
    assert.equal(db.salesInvoices.length, 0);
    assert.equal(db.salePayments.length, 0);
    assert.equal(db.cashTransactions.length, 0);
    assert.equal(db.stockMovements.length, 0);

    // Step B: Owner confirms same invoice (same idempotency key!) -> completes normally
    const { sale } = await createSale(
      {
        branchId: String(branchId),
        items: [{ medicineId: String(medId), quantity: 5 }],
        payments: [{ paymentMethod: PaymentMethodEnum.CASH, amountMinor: 50_000 }],
        invoiceType: SaleInvoiceTypeEnum.IMMEDIATE,
        idempotencyKey: "pos-partial-test-1",
        allowOutOfStockSale: true,
        confirmedOutOfStockItems: [
          { medicineId: String(medId), confirmedShortageBaseQty: 2 },
        ],
      },
      owner,
      "127.0.0.1",
    );

    assert.equal(sale.hasOutOfStockItems, true);
    assert.equal(sale.status, SaleStatusEnum.COMPLETED);
    assert.equal(sale.totalMinor, 50_000);
    assert.equal(sale.totalCogsMinor, 30_000); // 3*6000 + 2*6000
    assert.equal(sale.grossProfitMinor, 20_000);
    assert.equal(sale.items[0].soldWithoutStock, true);
    assert.equal(sale.items[0].fulfilledFromStockQuantity, 3);
    assert.equal(sale.items[0].shortageQuantity, 2);
    // Batch deducted ONLY by 3 -> 0 (NEVER negative!)
    assert.equal(db.stockBatches[0].remainingQuantity, 0);
    assert.equal(db.stockBatches[0].status, BatchStatusEnum.DEPLETED);
    assert.equal(db.pharmacyStocks[0].availableQuantity, 0);
    assert.equal(db.stockMovements.length, 1);
    assert.equal(db.stockMovements[0].quantityDelta, -3);
    assert.equal(db.salePayments.length, 1);
    assert.equal(db.cashTransactions.length, 1);

    // Step C: Retry with same idempotencyKey does NOT duplicate invoice or payment
    const retry = await createSale(
      {
        branchId: String(branchId),
        items: [{ medicineId: String(medId), quantity: 5 }],
        payments: [{ paymentMethod: PaymentMethodEnum.CASH, amountMinor: 50_000 }],
        invoiceType: SaleInvoiceTypeEnum.IMMEDIATE,
        idempotencyKey: "pos-partial-test-1",
        allowOutOfStockSale: true,
        confirmedOutOfStockItems: [
          { medicineId: String(medId), confirmedShortageBaseQty: 2 },
        ],
      },
      owner,
      "127.0.0.1",
    );
    assert.equal(retry.duplicate, true);
    assert.equal(db.salesInvoices.length, 1);
    assert.equal(db.salePayments.length, 1);

    // Step D: Customer returns all 5 sellable -> restocks ONLY 3 (never inflates stock to 5!), P&L nets to 0
    const ret = await createReturn(
      {
        salesInvoiceId: String(sale._id),
        items: [
          {
            salesInvoiceItemId: String(sale.items[0]._id),
            quantity: 5,
            condition: ReturnConditionEnum.SELLABLE,
          },
        ],
        paymentMethod: PaymentMethodEnum.CASH,
        reason: "Customer changed mind",
      },
      owner,
      "127.0.0.1",
    );

    assert.equal(ret.totalRefundMinor, 50_000);
    assert.equal(ret.restockedCogsMinor, 30_000);
    assert.equal(db.stockBatches[0].remainingQuantity, 3);
    assert.equal(db.pharmacyStocks[0].availableQuantity, 3);
    const returnMove = db.stockMovements[db.stockMovements.length - 1];
    assert.equal(returnMove.quantityDelta, 3);

    // Verify P&L metrics reconcile exactly to 0 net revenue, 0 net COGS, 0 gross profit
    const pnl = assembleProfitMetrics({
      sales: {
        grossSalesMinor: sale.subtotalMinor,
        cashSalesMinor: sale.totalMinor,
        salesCogsMinor: sale.totalCogsMinor,
        salesCount: 1,
      },
      returns: {
        cashRefundsMinor: ret.totalRefundMinor,
        restockedCogsMinor: ret.restockedCogsMinor,
        returnsCount: 1,
      },
    });
    assert.equal(pnl.netSalesRevenueMinor, 0);
    assert.equal(pnl.cogsMinor, 0);
    assert.equal(pnl.grossProfitMinor, 0);
  });

  it("4. Owner sells Reference Medicine Catalog item (zero stock, no verified cost): requires cost entry, creates NO inventory item or negative balance", async () => {
    activeHarness = createSaleHarness();
    const { db } = activeHarness;
    const ownerId = oid();
    const branchId = oid();
    const catalogId = oid();
    const owner = { _id: ownerId, ownerId, role: RoleEnum.OWNER, assignedBranchIds: [] };

    db.pharmacies.push({ _id: branchId, ownerId, name: "Main", status: BranchStatusEnum.ACTIVE });
    db.shifts.push({ _id: oid(), ownerId, branchId, status: ShiftStatusEnum.OPEN });
    db.settings.push({ scope: "tenant", ownerId, timezone: "Africa/Cairo" });
    db.medicineCatalog.push({
      _id: catalogId,
      nameEn: "Cataflam 50mg",
      nameAr: "كتافلام 50 مجم",
      referencePriceMinor: 8_000,
      isStripBased: false,
      stripsPerPack: 1,
    });

    // Attempting to confirm WITHOUT entering unit purchase cost MUST still fail with requiresCostInput: true
    await assert.rejects(
      () =>
        createSale(
          {
            branchId: String(branchId),
            items: [{ catalogRefId: String(catalogId), quantity: 2 }],
            payments: [{ paymentMethod: PaymentMethodEnum.CASH, amountMinor: 16_000 }],
            invoiceType: SaleInvoiceTypeEnum.IMMEDIATE,
            allowOutOfStockSale: true,
            confirmedOutOfStockItems: [
              { catalogRefId: String(catalogId), confirmedShortageBaseQty: 2 },
            ],
          },
          owner,
          "127.0.0.1",
        ),
      (err) => {
        assert.equal(err.cause?.status, 409);
        assert.equal(err.cause?.issues?.requiresCostInput, true);
        assert.equal(err.cause?.issues?.shortages?.[0]?.reliableUnitCostMinor, null);
        return true;
      },
    );

    // Confirm WITH explicit Owner-entered purchase cost (5500 minor/unit) -> succeeds!
    const { sale } = await createSale(
      {
        branchId: String(branchId),
        items: [{ catalogRefId: String(catalogId), quantity: 2 }],
        payments: [{ paymentMethod: PaymentMethodEnum.CASH, amountMinor: 16_000 }],
        invoiceType: SaleInvoiceTypeEnum.IMMEDIATE,
        allowOutOfStockSale: true,
        confirmedOutOfStockItems: [
          {
            catalogRefId: String(catalogId),
            confirmedShortageBaseQty: 2,
            shortageUnitCostMinor: 5_500,
          },
        ],
      },
      owner,
      "127.0.0.1",
    );

    assert.equal(sale.hasOutOfStockItems, true);
    assert.equal(sale.stockDeducted, false);
    assert.equal(sale.totalMinor, 16_000);
    assert.equal(sale.totalCogsMinor, 11_000);
    assert.equal(sale.grossProfitMinor, 5_000);
    assert.equal(sale.items[0].catalogRefId.toString(), String(catalogId));
    assert.equal(sale.items[0].medicineId, null);
    assert.equal(sale.items[0].shortageCostSource, "owner_entered");
    // Must NEVER auto-create inventory or medicine records!
    assert.equal(db.medicines.length, 0);
    assert.equal(db.pharmacyStocks.length, 0);
    assert.equal(db.stockMovements.length, 0);

    // Staff serialization strips COGS/cost snapshots even on out-of-stock invoices
    const staffView = serializeSale(
      db.salesInvoices[0],
      db.salesInvoiceItems,
      RoleEnum.STAFF,
    );
    assert.equal(staffView.totalCogsMinor, undefined);
    assert.equal(staffView.items[0].shortageUnitCostMinor, undefined);
    assert.equal(staffView.items[0].soldWithoutStock, true);
  });

  it("5. Concurrent stock change between confirmation and final checkout forces re-confirmation (never oversells)", async () => {
    activeHarness = createSaleHarness();
    const { db } = activeHarness;
    const ownerId = oid();
    const branchId = oid();
    const medId = oid();
    const owner = { _id: ownerId, ownerId, role: RoleEnum.OWNER, assignedBranchIds: [] };

    db.pharmacies.push({ _id: branchId, ownerId, name: "Main", status: BranchStatusEnum.ACTIVE });
    db.shifts.push({ _id: oid(), ownerId, branchId, status: ShiftStatusEnum.OPEN });
    db.settings.push({ scope: "tenant", ownerId, timezone: "Africa/Cairo" });
    db.medicines.push({
      _id: medId,
      scope: "tenant",
      ownerId,
      brandName: "Concor 5mg",
      defaultSellingPriceMinor: 6_000,
      defaultPurchasePriceMinor: 4_000,
    });
    db.pharmacyStocks.push({
      _id: oid(),
      ownerId,
      branchId,
      medicineId: medId,
      availableQuantity: 1, // Dropped from 3 -> 1 concurrently!
      weightedAvgCostMinor: 4_000,
      sellingPriceMinor: 6_000,
    });
    db.stockBatches.push({
      _id: oid(),
      ownerId,
      branchId,
      medicineId: medId,
      batchNumber: "B-CON-1",
      expiryDate: new Date(Date.now() + 180 * 86_400_000),
      remainingQuantity: 1,
      effectiveUnitCostMinor: 4_000,
      status: BatchStatusEnum.ACTIVE,
    });

    // Owner previously confirmed shortage of 2 (expecting 3 available), but now only 1 is available (shortage 4!)
    await assert.rejects(
      () =>
        createSale(
          {
            branchId: String(branchId),
            items: [{ medicineId: String(medId), quantity: 5 }],
            payments: [{ paymentMethod: PaymentMethodEnum.CASH, amountMinor: 30_000 }],
            invoiceType: SaleInvoiceTypeEnum.IMMEDIATE,
            allowOutOfStockSale: true,
            confirmedOutOfStockItems: [
              { medicineId: String(medId), confirmedShortageBaseQty: 2 },
            ],
          },
          owner,
          "127.0.0.1",
        ),
      (err) => {
        assert.equal(err.cause?.status, 409);
        assert.equal(err.cause?.issues?.code, "OUT_OF_STOCK_CONFIRMATION_REQUIRED");
        assert.equal(err.cause?.issues?.stockChanged, true);
        assert.equal(err.cause?.issues?.shortages?.[0]?.availableBaseQty, 1);
        assert.equal(err.cause?.issues?.shortages?.[0]?.shortageBaseQty, 4);
        return true;
      },
    );
    // Batch stayed untouched at 1 (transaction rolled back!)
    assert.equal(db.stockBatches[0].remainingQuantity, 1);
    assert.equal(db.salesInvoices.length, 0);
  });

  it("6. Employees and Super Admin are strictly blocked from bypassing stock validation", async (t) => {
    activeHarness = createSaleHarness();
    const { db } = activeHarness;
    const ownerId = oid();
    const staffId = oid();
    const branchId = oid();
    const medId = oid();
    const staff = {
      _id: staffId,
      ownerId,
      role: RoleEnum.STAFF,
      assignedBranchIds: [String(branchId)],
      permissions: { canCreateSales: true },
    };

    db.pharmacies.push({ _id: branchId, ownerId, name: "Main", status: BranchStatusEnum.ACTIVE });
    db.shifts.push({ _id: oid(), ownerId, branchId, status: ShiftStatusEnum.OPEN });
    db.settings.push({ scope: "tenant", ownerId, timezone: "Africa/Cairo" });
    db.medicines.push({
      _id: medId,
      scope: "tenant",
      ownerId,
      brandName: "Zithromax",
      defaultSellingPriceMinor: 9_000,
      defaultPurchasePriceMinor: 6_000,
    });

    // Staff attempting allowOutOfStockSale: true -> 403 Forbidden
    await assert.rejects(
      () =>
        createSale(
          {
            branchId: String(branchId),
            items: [{ medicineId: String(medId), quantity: 1 }],
            payments: [{ paymentMethod: PaymentMethodEnum.CASH, amountMinor: 9_000 }],
            invoiceType: SaleInvoiceTypeEnum.IMMEDIATE,
            allowOutOfStockSale: true,
            confirmedOutOfStockItems: [
              { medicineId: String(medId), confirmedShortageBaseQty: 1 },
            ],
          },
          staff,
          "127.0.0.1",
        ),
      (err) => {
        assert.equal(err.cause?.status, 403);
        return true;
      },
    );

    // Staff without flag on 0 stock -> standard 400 Insufficient stock rejection
    await assert.rejects(
      () =>
        createSale(
          {
            branchId: String(branchId),
            items: [{ medicineId: String(medId), quantity: 1 }],
            payments: [{ paymentMethod: PaymentMethodEnum.CASH, amountMinor: 9_000 }],
            invoiceType: SaleInvoiceTypeEnum.IMMEDIATE,
          },
          staff,
          "127.0.0.1",
        ),
      (err) => {
        assert.equal(err.cause?.status, 400);
        assert.match(err.message, /Insufficient non-expired stock/i);
        return true;
      },
    );

    // Super Admin attempting POST /sales -> 403 Forbidden at route authorization layer
    const adminId = oid();
    t.mock.method(SessionModel, "findOne", () => ({
      lean: async () => ({
        _id: oid(),
        userId: adminId,
        lastActivityAt: new Date(),
        expiresAt: new Date(Date.now() + 3600_000),
      }),
    }));
    t.mock.method(SessionModel, "updateOne", async () => ({ modifiedCount: 1 }));
    t.mock.method(UserModel, "findById", () => ({
      lean: async () => ({
        _id: adminId,
        role: RoleEnum.SUPER_ADMIN,
        status: "active",
      }),
    }));
    const app = createApp();
    const res = await request(app)
      .post("/sales")
      .set("Authorization", "Bearer admin-token")
      .send({
        branchId: String(branchId),
        items: [{ medicineId: String(medId), quantity: 1 }],
        allowOutOfStockSale: true,
      });
    assert.equal(res.status, 403);
    assert.equal(buildOutOfStockItemKey({ medicineId: medId }), `med:${medId}`);
  });
});
