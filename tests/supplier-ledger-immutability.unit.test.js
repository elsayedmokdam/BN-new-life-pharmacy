import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
  ActivityActionEnum,
  BatchStatusEnum,
  BranchStatusEnum,
  PaymentMethodEnum,
  PurchaseReturnStatusEnum,
  PurchaseStatusEnum,
  RoleEnum,
  StockMovementTypeEnum,
  SupplierLedgerTypeEnum,
} from "../src/common/enum/index.js";
import {
  ActivityLogModel,
  CounterModel,
  MedicineModel,
  NotificationModel,
  PharmacyModel,
  PharmacyStockModel,
  PurchaseInvoiceItemModel,
  PurchaseInvoiceModel,
  PurchaseReturnModel,
  SettingModel,
  StockBatchModel,
  StockMovementModel,
  SubscriptionModel,
  SupplierCreditModel,
  SupplierLedgerModel,
  SupplierModel,
  SupplierPaymentModel,
  TenantMedicineSettingModel,
} from "../src/DB/models/index.js";
import {
  appendSupplierLedgerEntry,
  backfillSupplierLedgerForSupplier,
  computeSupplierLedgerSummary,
  recordSupplierPayment,
  reverseSupplierPayment,
} from "../src/modules/supplier/supplierLedger.service.js";
import {
  approvePurchase,
  cancelPurchase,
} from "../src/modules/purchase/purchase.service.js";
import { approvePurchaseReturn } from "../src/modules/purchase/purchaseReturn.service.js";

const oid = () => new mongoose.Types.ObjectId();

/**
 * Helper: runs real Mongoose schema validation + pre("save") hooks (including
 * `immutableModel`) on a candidate document so tests genuinely exercise
 * `immutable.js` and `supplierLedger.model.js` without bypassing them.
 */
const validateAndRunPreSaveHooks = async (Model, rawDoc, { isNew = true } = {}) => {
  const doc = new Model(rawDoc);
  doc.$__isNew = isNew;
  doc.isNew = isNew;
  await doc.validate();
  await new Promise((resolve, reject) => {
    Model.schema.s.hooks.execPre("save", doc, [], (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
  return doc;
};

/**
 * Matches a simple MongoDB filter object against an in-memory record.
 */
const matchesFilter = (record, filter = {}) => {
  for (const [k, cond] of Object.entries(filter)) {
    const val = record[k];
    if (cond && typeof cond === "object" && !(cond instanceof mongoose.Types.ObjectId) && !(cond instanceof Date)) {
      if ("$in" in cond) {
        const set = cond.$in.map(String);
        if (!set.includes(String(val))) return false;
      }
      if ("$ne" in cond) {
        if (String(val) === String(cond.$ne)) return false;
      }
      if ("$gte" in cond) {
        if (!(val >= cond.$gte)) return false;
      }
      if ("$gt" in cond) {
        if (!(val > cond.$gt)) return false;
      }
      if ("$lte" in cond) {
        if (!(val <= cond.$lte)) return false;
      }
    } else if (cond === null) {
      if (val !== null && val !== undefined) return false;
    } else {
      if (String(val) !== String(cond)) return false;
    }
  }
  return true;
};

/**
 * Chainable Mongoose-like query wrapper supporting .session(), .select(), .populate(), .sort(), .lean().
 */
const makeQuery = (resolver) => {
  let _session = null;
  const q = {
    session(s) {
      _session = s;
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
      return Promise.resolve()
        .then(() => resolver({ session: _session }))
        .then(onFulfilled, onRejected);
    },
    catch(onRejected) {
      return q.then(undefined, onRejected);
    },
  };
  return q;
};

const deepCloneRecords = (rows) =>
  rows.map((r) => {
    const copy = {};
    for (const [k, v] of Object.entries(r)) {
      if (v instanceof mongoose.Types.ObjectId) copy[k] = new mongoose.Types.ObjectId(v);
      else if (v instanceof Date) copy[k] = new Date(v.getTime());
      else if (Array.isArray(v)) copy[k] = deepCloneRecords(v);
      else if (v && typeof v === "object") copy[k] = deepCloneRecords([v])[0];
      else copy[k] = v;
    }
    return copy;
  });

/**
 * Creates a self-contained in-memory transactional store with real Mongoose
 * `immutableModel` hooks kept active on all immutable models.
 *
 * IMPORTANT: Blocked mutation methods (`findOneAndUpdate`, `updateOne`,
 * `deleteOne`, etc.) on immutable models (`SupplierLedgerModel`,
 * `StockMovementModel`, `ActivityLogModel`) are deliberately NOT mocked, so
 * any accidental mutation call immediately triggers `immutable.js` and fails!
 */
const createTransactionalHarness = () => {
  const restorations = [];
  const patch = (obj, prop, replacement) => {
    const original = obj[prop];
    obj[prop] = replacement;
    restorations.push(() => {
      obj[prop] = original;
    });
  };

  const db = {
    pharmacies: [],
    settings: [],
    medicines: [],
    tenantMedSettings: [],
    suppliers: [],
    purchases: [],
    purchaseItems: [],
    stockBatches: [],
    pharmacyStocks: [],
    stockMovements: [],
    supplierLedger: [],
    activityLogs: [],
    purchaseReturns: [],
    supplierCredits: [],
    supplierPayments: [],
    notifications: [],
    counters: new Map(),
  };

  const assertSessionUsable = (session) => {
    if (session && session.aborted) {
      const err = new Error(
        "Transaction has been aborted (cannot reuse session after write error)",
      );
      err.code = 251;
      throw err;
    }
  };

  const snapshotDb = () => {
    const snap = {};
    for (const [k, v] of Object.entries(db)) {
      snap[k] = v instanceof Map ? new Map(v) : deepCloneRecords(v);
    }
    return snap;
  };

  const restoreSnapshot = (snap) => {
    for (const [k, v] of Object.entries(snap)) {
      db[k] = v;
    }
  };

  // Real ACID rollback semantics for runInTransaction -> mongoose.connection.transaction
  patch(mongoose.connection, "transaction", async (fn) => {
    const snap = snapshotDb();
    const session = { id: oid().toString(), inTransaction: true, aborted: false };
    try {
      const result = await fn(session);
      if (session.aborted) {
        throw new Error("Transaction attempted to commit an aborted session");
      }
      return result;
    } catch (err) {
      session.aborted = true;
      restoreSnapshot(snap);
      throw err;
    }
  });

  const makeLiveDoc = (collectionKey, record) => {
    const proxy = Object.assign({}, record, {
      save: async ({ session } = {}) => {
        assertSessionUsable(session);
        const idx = db[collectionKey].findIndex(
          (r) => String(r._id) === String(proxy._id),
        );
        const plain = {};
        for (const [k, v] of Object.entries(proxy)) {
          if (typeof v !== "function") plain[k] = v;
        }
        if (idx >= 0) db[collectionKey][idx] = plain;
        else db[collectionKey].push(plain);
        return proxy;
      },
      toObject: () => {
        const plain = {};
        for (const [k, v] of Object.entries(proxy)) {
          if (typeof v !== "function") plain[k] = v;
        }
        return plain;
      },
    });
    return proxy;
  };

  const supplierLedgerKey = (doc) =>
    `${String(doc.ownerId)}:${doc.sourceType}:${String(doc.sourceId)}:${doc.type}`;

  // --- IMMUTABLE MODELS: only read + append-only create/insertMany are wired ---
  // Notice: findOneAndUpdate, updateOne, deleteOne, etc. stay UNTOUCHED so
  // `immutable.js` pre-hooks actively reject any mutation!

  let customCreateHook = null;
  let customInsertManyHook = null;

  patch(SupplierLedgerModel, "findOne", (filter) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      return db.supplierLedger.find((r) => matchesFilter(r, filter)) ?? null;
    }),
  );
  patch(SupplierLedgerModel, "find", (filter) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      return db.supplierLedger.filter((r) => matchesFilter(r, filter));
    }),
  );
  patch(SupplierLedgerModel, "create", async (docs, opts = {}) => {
    const session = opts?.session ?? null;
    assertSessionUsable(session);
    const list = Array.isArray(docs) ? docs : [docs];
    const created = [];
    for (const raw of list) {
      if (customCreateHook) {
        await customCreateHook(raw, { session });
      }
      const validated = await validateAndRunPreSaveHooks(
        SupplierLedgerModel,
        raw,
        { isNew: true },
      );
      const plain = validated.toObject();
      const key = supplierLedgerKey(plain);
      if (db.supplierLedger.some((e) => supplierLedgerKey(e) === key)) {
        if (session) session.aborted = true;
        const dup = new Error(`E11000 duplicate key error on supplier_ledger (${key})`);
        dup.code = 11000;
        throw dup;
      }
      db.supplierLedger.push(plain);
      created.push(plain);
    }
    return Array.isArray(docs) ? created : created[0];
  });
  patch(SupplierLedgerModel, "insertMany", async (docs, opts = {}) => {
    if (customInsertManyHook) {
      await customInsertManyHook(docs, opts);
    }
    const inserted = [];
    const writeErrors = [];
    for (let i = 0; i < docs.length; i += 1) {
      const validated = await validateAndRunPreSaveHooks(
        SupplierLedgerModel,
        docs[i],
        { isNew: true },
      );
      const plain = validated.toObject();
      const key = supplierLedgerKey(plain);
      if (db.supplierLedger.some((e) => supplierLedgerKey(e) === key)) {
        writeErrors.push({ index: i, code: 11000, errmsg: `E11000 dup ${key}` });
        if (opts?.ordered !== false) break;
      } else {
        db.supplierLedger.push(plain);
        inserted.push(plain);
      }
    }
    if (writeErrors.length) {
      const err = new Error("E11000 duplicate key error collection: supplier_ledger");
      err.code = 11000;
      err.writeErrors = writeErrors;
      err.insertedDocs = inserted;
      throw err;
    }
    return inserted;
  });

  // StockMovementModel (immutable — only create/find wired)
  patch(StockMovementModel, "create", async (docs, opts = {}) => {
    assertSessionUsable(opts?.session);
    const list = Array.isArray(docs) ? docs : [docs];
    const created = [];
    for (const raw of list) {
      const validated = await validateAndRunPreSaveHooks(
        StockMovementModel,
        raw,
        { isNew: true },
      );
      const plain = validated.toObject();
      db.stockMovements.push(plain);
      created.push(plain);
    }
    return Array.isArray(docs) ? created : created[0];
  });

  // ActivityLogModel (immutable — only create wired, supports fault injection)
  let failNextActivityLog = null;
  patch(ActivityLogModel, "create", async (docs, opts = {}) => {
    assertSessionUsable(opts?.session);
    if (failNextActivityLog) {
      const err = failNextActivityLog;
      failNextActivityLog = null;
      throw err;
    }
    const list = Array.isArray(docs) ? docs : [docs];
    const created = [];
    for (const raw of list) {
      const validated = await validateAndRunPreSaveHooks(
        ActivityLogModel,
        raw,
        { isNew: true },
      );
      const plain = validated.toObject();
      db.activityLogs.push(plain);
      created.push(plain);
    }
    return Array.isArray(docs) ? created : created[0];
  });

  // --- MUTABLE OPERATIONAL MODELS ---
  patch(PharmacyModel, "findOne", (filter) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      return db.pharmacies.find((r) => matchesFilter(r, filter)) ?? null;
    }),
  );

  patch(SettingModel, "findOne", (filter) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      return db.settings.find((r) => matchesFilter(r, filter)) ?? null;
    }),
  );

  patch(MedicineModel, "findById", (id) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      return db.medicines.find((r) => String(r._id) === String(id)) ?? null;
    }),
  );

  patch(TenantMedicineSettingModel, "findOne", (filter) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      return db.tenantMedSettings.find((r) => matchesFilter(r, filter)) ?? null;
    }),
  );

  patch(SupplierModel, "findOne", (filter) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      return db.suppliers.find((r) => matchesFilter(r, filter)) ?? null;
    }),
  );

  patch(NotificationModel, "updateMany", async () => ({ modifiedCount: 0 }));

  patch(CounterModel, "findOneAndUpdate", async ({ _id }) => {
    const next = (db.counters.get(_id) ?? 0) + 1;
    db.counters.set(_id, next);
    return { _id, seq: next };
  });

  // SubscriptionModel — skip background forecast recalculation in supplier-ledger harness
  patch(SubscriptionModel, "findOne", () =>
    makeQuery(() => ({
      status: "active",
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
      planSnapshot: { features: { inventoryForecasting: false } },
    })),
  );

  // PurchaseInvoiceModel
  patch(PurchaseInvoiceModel, "findOne", (filter) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      const rec = db.purchases.find((r) => matchesFilter(r, filter));
      return rec ? { ...rec } : null;
    }),
  );
  patch(PurchaseInvoiceModel, "find", (filter) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      return db.purchases
        .filter((r) => matchesFilter(r, filter))
        .map((r) => ({ ...r }));
    }),
  );
  patch(PurchaseInvoiceModel, "findOneAndUpdate", (filter, update, opts = {}) =>
    makeQuery(({ session }) => {
      const s = session ?? opts?.session;
      assertSessionUsable(s);
      const rec = db.purchases.find((r) => matchesFilter(r, filter));
      if (!rec) return null;
      const before = { ...rec };
      if (update.$set) Object.assign(rec, update.$set);
      return opts?.new === false ? before : { ...rec };
    }),
  );

  // PurchaseInvoiceItemModel
  patch(PurchaseInvoiceItemModel, "find", (filter) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      return db.purchaseItems
        .filter((r) => matchesFilter(r, filter))
        .map((r) => makeLiveDoc("purchaseItems", r));
    }),
  );
  patch(PurchaseInvoiceItemModel, "findOne", (filter) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      const rec = db.purchaseItems.find((r) => matchesFilter(r, filter));
      return rec ? makeLiveDoc("purchaseItems", rec) : null;
    }),
  );

  // StockBatchModel
  patch(StockBatchModel, "create", async (docs, opts = {}) => {
    assertSessionUsable(opts?.session);
    const list = Array.isArray(docs) ? docs : [docs];
    const created = list.map((d) => {
      const rec = { _id: d._id ?? oid(), ...d };
      db.stockBatches.push(rec);
      return makeLiveDoc("stockBatches", rec);
    });
    return Array.isArray(docs) ? created : created[0];
  });
  patch(StockBatchModel, "find", (filter) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      return db.stockBatches.filter((r) => matchesFilter(r, filter));
    }),
  );
  patch(StockBatchModel, "findOne", (filter) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      const rec = db.stockBatches.find((r) => matchesFilter(r, filter));
      return rec ? makeLiveDoc("stockBatches", rec) : null;
    }),
  );
  patch(StockBatchModel, "findOneAndUpdate", (filter, update, opts = {}) =>
    makeQuery(({ session }) => {
      const s = session ?? opts?.session;
      assertSessionUsable(s);
      const rec = db.stockBatches.find((r) => matchesFilter(r, filter));
      if (!rec) return null;
      if (update.$inc) {
        for (const [k, delta] of Object.entries(update.$inc)) {
          rec[k] = (rec[k] ?? 0) + delta;
        }
      }
      if (update.$set) Object.assign(rec, update.$set);
      return makeLiveDoc("stockBatches", rec);
    }),
  );
  patch(StockBatchModel, "aggregate", (pipeline = []) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      const matchStage = pipeline.find((s) => s.$match)?.$match ?? {};
      const matched = db.stockBatches.filter((r) => matchesFilter(r, matchStage));
      if (!matched.length) return [];
      const totalQty = matched.reduce((acc, b) => acc + (b.remainingQuantity ?? 0), 0);
      const nearestExpiryDate = matched.reduce(
        (min, b) => (!min || b.expiryDate < min ? b.expiryDate : min),
        null,
      );
      return [{ _id: null, totalQty, nearestExpiryDate }];
    }),
  );

  // PharmacyStockModel
  patch(PharmacyStockModel, "findOne", (filter) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      const rec = db.pharmacyStocks.find((r) => matchesFilter(r, filter));
      return rec ? makeLiveDoc("pharmacyStocks", rec) : null;
    }),
  );
  patch(PharmacyStockModel, "create", async (docs, opts = {}) => {
    assertSessionUsable(opts?.session);
    const list = Array.isArray(docs) ? docs : [docs];
    const created = list.map((d) => {
      const rec = { _id: d._id ?? oid(), ...d };
      db.pharmacyStocks.push(rec);
      return makeLiveDoc("pharmacyStocks", rec);
    });
    return Array.isArray(docs) ? created : created[0];
  });
  patch(PharmacyStockModel, "findOneAndUpdate", (filter, update, opts = {}) =>
    makeQuery(({ session }) => {
      const s = session ?? opts?.session;
      assertSessionUsable(s);
      const rec = db.pharmacyStocks.find((r) => matchesFilter(r, filter));
      if (!rec) return null;
      if (update.$set) Object.assign(rec, update.$set);
      return { ...rec };
    }),
  );

  // PurchaseReturnModel
  patch(PurchaseReturnModel, "find", (filter) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      return db.purchaseReturns.filter((r) => matchesFilter(r, filter));
    }),
  );
  patch(PurchaseReturnModel, "findOne", (filter) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      return db.purchaseReturns.find((r) => matchesFilter(r, filter)) ?? null;
    }),
  );
  patch(PurchaseReturnModel, "findOneAndUpdate", (filter, update, opts = {}) =>
    makeQuery(({ session }) => {
      const s = session ?? opts?.session;
      assertSessionUsable(s);
      const rec = db.purchaseReturns.find((r) => matchesFilter(r, filter));
      if (!rec) return null;
      if (update.$set) Object.assign(rec, update.$set);
      return makeLiveDoc("purchaseReturns", rec);
    }),
  );

  // SupplierCreditModel
  patch(SupplierCreditModel, "find", (filter) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      return db.supplierCredits.filter((r) => matchesFilter(r, filter));
    }),
  );
  patch(SupplierCreditModel, "create", async (docs, opts = {}) => {
    assertSessionUsable(opts?.session);
    const list = Array.isArray(docs) ? docs : [docs];
    const created = list.map((d) => {
      const rec = { _id: d._id ?? oid(), ...d };
      db.supplierCredits.push(rec);
      return makeLiveDoc("supplierCredits", rec);
    });
    return Array.isArray(docs) ? created : created[0];
  });

  // SupplierPaymentModel
  patch(SupplierPaymentModel, "findOne", (filter) =>
    makeQuery(({ session }) => {
      assertSessionUsable(session);
      return db.supplierPayments.find((r) => matchesFilter(r, filter)) ?? null;
    }),
  );
  patch(SupplierPaymentModel, "create", async (docs, opts = {}) => {
    assertSessionUsable(opts?.session);
    const list = Array.isArray(docs) ? docs : [docs];
    const created = list.map((d) => {
      const rec = { _id: d._id ?? oid(), ...d };
      db.supplierPayments.push(rec);
      return makeLiveDoc("supplierPayments", rec);
    });
    return Array.isArray(docs) ? created : created[0];
  });
  patch(SupplierPaymentModel, "findOneAndUpdate", (filter, update, opts = {}) =>
    makeQuery(({ session }) => {
      const s = session ?? opts?.session;
      assertSessionUsable(s);
      const rec = db.supplierPayments.find((r) => matchesFilter(r, filter));
      if (!rec) return null;
      if (update.$set) Object.assign(rec, update.$set);
      return makeLiveDoc("supplierPayments", rec);
    }),
  );

  return {
    db,
    setCustomCreateHook: (fn) => {
      customCreateHook = fn;
    },
    setCustomInsertManyHook: (fn) => {
      customInsertManyHook = fn;
    },
    injectNextActivityLogError: (err) => {
      failNextActivityLog = err;
    },
    cleanup: () => {
      while (restorations.length) restorations.pop()();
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

describe("Append-Only Immutability & Supplier Ledger Regression Suite", () => {
  it("preserves strict immutableModel protection on SupplierLedgerModel and StockMovementModel", async () => {
    const blockedOps = [
      () => SupplierLedgerModel.findOneAndUpdate({ _id: oid() }, { $set: { description: "tamper" } }),
      () => SupplierLedgerModel.updateOne({ _id: oid() }, { $set: { deltaMinor: 999 } }),
      () => SupplierLedgerModel.updateMany({}, { $set: { deltaMinor: 0 } }),
      () => SupplierLedgerModel.deleteOne({ _id: oid() }),
      () => SupplierLedgerModel.deleteMany({}),
      () => SupplierLedgerModel.replaceOne({ _id: oid() }, { deltaMinor: 1 }),
      () => SupplierLedgerModel.findOneAndDelete({ _id: oid() }),
      () => SupplierLedgerModel.findOneAndReplace({ _id: oid() }, { deltaMinor: 1 }),
      () => StockMovementModel.findOneAndUpdate({ _id: oid() }, { $set: { quantityDelta: 999 } }),
      () => StockMovementModel.updateOne({ _id: oid() }, { $set: { quantityDelta: 0 } }),
      () => StockMovementModel.deleteOne({ _id: oid() }),
    ];

    for (const runOp of blockedOps) {
      await assert.rejects(
        async () => {
          await runOp();
        },
        /This collection is immutable \(append-only\)/,
      );
    }

    // Saving an existing (isNew = false) document MUST also remain blocked
    await assert.rejects(
      async () => {
        await validateAndRunPreSaveHooks(
          SupplierLedgerModel,
          {
            ownerId: oid(),
            supplierId: oid(),
            type: SupplierLedgerTypeEnum.PURCHASE_APPROVED,
            deltaMinor: 5000,
            sourceType: "purchase_invoice",
            sourceId: oid(),
          },
          { isNew: false },
        );
      },
      /This collection is immutable \(append-only\)/,
    );
  });

  it("appendSupplierLedgerEntry uses read-before-insert, recovers non-tx 11000 races, and never swallows 11000 inside a transaction", async () => {
    activeHarness = createTransactionalHarness();
    const { db, setCustomCreateHook } = activeHarness;

    const ownerA = oid();
    const ownerB = oid();
    const supplierId = oid();
    const invoiceId = oid();

    // 1. Fresh insert succeeds via append-only create
    const first = await appendSupplierLedgerEntry({
      ownerId: ownerA,
      supplierId,
      type: SupplierLedgerTypeEnum.PURCHASE_APPROVED,
      deltaMinor: 150_000,
      sourceType: "purchase_invoice",
      sourceId: invoiceId,
      referenceNumber: "PUR-000001",
    });
    assert.ok(first);
    assert.equal(first.deltaMinor, 150_000);
    assert.equal(db.supplierLedger.length, 1);

    // 2. Idempotent replay returns existing record without inserting duplicate
    const replay = await appendSupplierLedgerEntry({
      ownerId: ownerA,
      supplierId,
      type: SupplierLedgerTypeEnum.PURCHASE_APPROVED,
      deltaMinor: 150_000,
      sourceType: "purchase_invoice",
      sourceId: invoiceId,
      referenceNumber: "PUR-000001",
    });
    assert.equal(String(replay._id), String(first._id));
    assert.equal(db.supplierLedger.length, 1);

    // 3. Tenant isolation: same sourceId under ownerB is a separate entry
    const tenantBEntry = await appendSupplierLedgerEntry({
      ownerId: ownerB,
      supplierId: oid(),
      type: SupplierLedgerTypeEnum.PURCHASE_APPROVED,
      deltaMinor: 75_000,
      sourceType: "purchase_invoice",
      sourceId: invoiceId,
      referenceNumber: "PUR-000001",
    });
    assert.notEqual(String(tenantBEntry._id), String(first._id));
    assert.equal(db.supplierLedger.length, 2);

    // 4. Non-transactional concurrent race (11000 between findOne and create) recovers cleanly
    const raceInvoiceId = oid();
    setCustomCreateHook(async (raw) => {
      // Simulate another concurrent writer inserting the exact same key right before create
      db.supplierLedger.push({
        _id: oid(),
        ...raw,
      });
    });
    const recovered = await appendSupplierLedgerEntry({
      ownerId: ownerA,
      supplierId,
      type: SupplierLedgerTypeEnum.PURCHASE_APPROVED,
      deltaMinor: 25_000,
      sourceType: "purchase_invoice",
      sourceId: raceInvoiceId,
      referenceNumber: "PUR-RACE-1",
    });
    assert.ok(recovered);
    assert.equal(recovered.referenceNumber, "PUR-RACE-1");
    assert.equal(db.supplierLedger.length, 3);

    // 5. Transactional 11000 MUST NOT be caught/swallowed; session must abort & roll back
    const txRaceInvoiceId = oid();
    setCustomCreateHook(async (raw) => {
      // Simulate an external concurrent commit colliding inside create
      db.supplierLedger.push({
        _id: oid(),
        ...raw,
      });
    });
    await assert.rejects(
      async () => {
        await mongoose.connection.transaction(async (session) => {
          await appendSupplierLedgerEntry({
            session,
            ownerId: ownerA,
            supplierId,
            type: SupplierLedgerTypeEnum.PURCHASE_APPROVED,
            deltaMinor: 30_000,
            sourceType: "purchase_invoice",
            sourceId: txRaceInvoiceId,
          });
        });
      },
      (err) => err?.code === 11000,
    );
    // Transaction rolled back cleanly
    assert.equal(
      db.supplierLedger.some((e) => String(e.sourceId) === String(txRaceInvoiceId)),
      false,
    );
  });

  it("backfillSupplierLedgerForSupplier uses append-only inserts, handles repeated/concurrent runs, and rethrows real errors", async () => {
    activeHarness = createTransactionalHarness();
    const { db, setCustomInsertManyHook } = activeHarness;

    const ownerId = oid();
    const supplierId = oid();
    const branchId = oid();
    const purchaseId = oid();
    const returnId = oid();
    const standaloneCreditId = oid();

    db.purchases.push({
      _id: purchaseId,
      ownerId,
      supplierId,
      branchId,
      invoiceNumber: "PUR-100",
      status: PurchaseStatusEnum.APPROVED,
      totalMinor: 200_000,
      approvedAt: new Date("2026-06-01T10:00:00Z"),
    });
    db.purchaseReturns.push({
      _id: returnId,
      ownerId,
      supplierId,
      branchId,
      returnNumber: "PRET-100",
      status: PurchaseReturnStatusEnum.APPROVED,
      totalAmountMinor: 40_000,
      reason: "Damaged",
      approvedAt: new Date("2026-06-02T10:00:00Z"),
    });
    // Linked credit (purchaseReturnId != null) must NEVER be double-counted
    db.supplierCredits.push({
      _id: oid(),
      ownerId,
      supplierId,
      branchId,
      purchaseReturnId: returnId,
      creditNumber: "SCR-LINKED",
      amountMinor: 40_000,
      createdAt: new Date("2026-06-02T10:00:00Z"),
    });
    // Standalone credit (purchaseReturnId === null) SHOULD be backfilled
    db.supplierCredits.push({
      _id: standaloneCreditId,
      ownerId,
      supplierId,
      branchId,
      purchaseReturnId: null,
      creditNumber: "SCR-STAND",
      amountMinor: 10_000,
      notes: "Rebate",
      createdAt: new Date("2026-06-03T10:00:00Z"),
    });

    // Spy on bulkWrite to guarantee backfill NEVER calls mutation bulkWrite
    const origBulkWrite = SupplierLedgerModel.bulkWrite;
    let bulkWriteCalls = 0;
    SupplierLedgerModel.bulkWrite = () => {
      bulkWriteCalls += 1;
      throw new Error("bulkWrite must not be used on append-only supplier_ledger");
    };

    try {
      // Concurrent parallel backfills racing on the unique compound index
      await Promise.all([
        backfillSupplierLedgerForSupplier(ownerId, supplierId),
        backfillSupplierLedgerForSupplier(ownerId, supplierId),
      ]);

      assert.equal(bulkWriteCalls, 0);
      assert.equal(db.supplierLedger.length, 3);
      const summary = computeSupplierLedgerSummary(db.supplierLedger);
      assert.equal(summary.totalPurchasesMinor, 200_000);
      assert.equal(summary.totalReturnsMinor, 40_000);
      assert.equal(summary.totalCreditsMinor, 10_000);
      assert.equal(summary.outstandingPayableMinor, 150_000);

      // Repeated sequential backfill makes zero insertMany calls and alters nothing
      let insertManyCalls = 0;
      setCustomInsertManyHook(async () => {
        insertManyCalls += 1;
      });
      await backfillSupplierLedgerForSupplier(ownerId, supplierId);
      assert.equal(insertManyCalls, 0);
      assert.equal(db.supplierLedger.length, 3);

      // Non-duplicate error is NOT silently swallowed
      db.purchases.push({
        _id: oid(),
        ownerId,
        supplierId,
        branchId,
        invoiceNumber: "PUR-101",
        status: PurchaseStatusEnum.APPROVED,
        totalMinor: 50_000,
        approvedAt: new Date("2026-06-04T10:00:00Z"),
      });
      setCustomInsertManyHook(async () => {
        const boom = new Error("Simulated DB outage");
        boom.code = 89;
        throw boom;
      });
      await assert.rejects(
        () => backfillSupplierLedgerForSupplier(ownerId, supplierId),
        /Simulated DB outage/,
      );
    } finally {
      SupplierLedgerModel.bulkWrite = origBulkWrite;
    }
  });

  it("executes all 5 affected workflows (approvePurchase, approvePurchaseReturn, recordSupplierPayment, reverseSupplierPayment, cancelPurchase) without hitting immutableModel errors", async () => {
    activeHarness = createTransactionalHarness();
    const { db } = activeHarness;

    const ownerId = oid();
    const userId = oid();
    const branchId = oid();
    const supplierId = oid();
    const medicineId = oid();

    const ownerUser = {
      _id: userId,
      ownerId,
      role: RoleEnum.OWNER,
      assignedBranchIds: [],
    };

    db.pharmacies.push({
      _id: branchId,
      ownerId,
      name: "Main Branch",
      status: BranchStatusEnum.ACTIVE,
    });
    db.settings.push({
      _id: oid(),
      scope: "tenant",
      ownerId,
      timezone: "Africa/Cairo",
      defaultMinStockThreshold: 5,
    });
    db.medicines.push({
      _id: medicineId,
      name: "Panadol Extra",
      defaultSellingPriceMinor: 5000,
    });
    db.suppliers.push({
      _id: supplierId,
      ownerId,
      name: "United Pharma",
    });

    // --- WORKFLOW 1: Purchase Approval ---
    const purchase1Id = oid();
    const purchase1ItemId = oid();
    const expiryDate = new Date(Date.now() + 180 * 86_400_000);
    db.purchases.push({
      _id: purchase1Id,
      ownerId,
      branchId,
      supplierId,
      invoiceNumber: "PUR-000001",
      status: PurchaseStatusEnum.DRAFT,
      totalMinor: 100_000,
      createdAt: new Date(),
    });
    db.purchaseItems.push({
      _id: purchase1ItemId,
      ownerId,
      purchaseInvoiceId: purchase1Id,
      medicineId,
      quantity: 10,
      bonusQuantity: 2,
      stripsPerPackSnapshot: 1,
      receivedBaseUnits: 12,
      unitPurchasePriceMinor: 10_000,
      effectiveUnitCostMinor: 8_333,
      lineNetTotalMinor: 100_000,
      sellingPriceMinor: 12_000,
      batchNumber: "B-001",
      expiryDate,
    });

    const approved = await approvePurchase(purchase1Id, ownerUser, "127.0.0.1");
    assert.equal(approved.status, PurchaseStatusEnum.APPROVED);
    assert.equal(db.stockBatches.length, 1);
    assert.equal(db.stockBatches[0].remainingQuantity, 12);
    assert.equal(db.pharmacyStocks.length, 1);
    assert.equal(db.pharmacyStocks[0].availableQuantity, 12);
    assert.equal(db.stockMovements.length, 1);
    assert.equal(db.stockMovements[0].type, StockMovementTypeEnum.PURCHASE_IN);
    assert.equal(db.supplierLedger.length, 1);
    assert.equal(db.supplierLedger[0].type, SupplierLedgerTypeEnum.PURCHASE_APPROVED);
    assert.equal(db.supplierLedger[0].deltaMinor, 100_000);
    assert.equal(db.activityLogs.length, 1);
    assert.equal(db.activityLogs[0].action, ActivityActionEnum.PURCHASE_APPROVED);

    // Duplicate approval must be rejected with ConflictException & zero duplicate entries
    await assert.rejects(
      () => approvePurchase(purchase1Id, ownerUser, "127.0.0.1"),
      /already approved or cancelled/i,
    );
    assert.equal(db.stockBatches.length, 1);
    assert.equal(db.stockMovements.length, 1);
    assert.equal(db.supplierLedger.length, 1);

    // --- WORKFLOW 2: Purchase Return Approval ---
    const returnId = oid();
    db.purchaseReturns.push({
      _id: returnId,
      ownerId,
      branchId,
      supplierId,
      purchaseInvoiceId: purchase1Id,
      returnNumber: "PRET-000001",
      status: PurchaseReturnStatusEnum.PENDING_APPROVAL,
      reason: "Short expiry",
      totalAmountMinor: 25_000,
      items: [
        {
          purchaseInvoiceItemId: purchase1ItemId,
          batchId: db.stockBatches[0]._id,
          medicineId,
          batchNumber: "B-001",
          quantity: 3,
          unitCostMinor: 8_333,
          lineTotalMinor: 25_000,
        },
      ],
    });

    const approvedReturn = await approvePurchaseReturn(returnId, ownerUser, "127.0.0.1");
    assert.equal(approvedReturn.status, PurchaseReturnStatusEnum.APPROVED);
    assert.equal(db.stockBatches[0].remainingQuantity, 9);
    assert.equal(db.pharmacyStocks[0].availableQuantity, 9);
    assert.equal(db.supplierCredits.length, 1);
    assert.equal(db.stockMovements.length, 2);
    assert.equal(db.stockMovements[1].type, StockMovementTypeEnum.PURCHASE_RETURN_OUT);
    assert.equal(db.supplierLedger.length, 2);
    assert.equal(db.supplierLedger[1].type, SupplierLedgerTypeEnum.PURCHASE_RETURN_APPROVED);
    assert.equal(db.supplierLedger[1].deltaMinor, -25_000);

    // --- WORKFLOW 3: Supplier Payment Recording ---
    const { payment } = await recordSupplierPayment(
      supplierId,
      {
        branchId,
        amountMinor: 50_000,
        paymentMethod: PaymentMethodEnum.BANK_TRANSFER,
        paidFromDrawer: false,
        referenceNumber: "TRX-999",
        notes: "Partial bank transfer",
      },
      null,
      ownerUser,
      "127.0.0.1",
    );
    assert.equal(payment.amountMinor, 50_000);
    assert.equal(db.supplierLedger.length, 3);
    assert.equal(db.supplierLedger[2].type, SupplierLedgerTypeEnum.SUPPLIER_PAYMENT);
    assert.equal(db.supplierLedger[2].deltaMinor, -50_000);

    // --- WORKFLOW 4: Supplier Payment Reversal ---
    const reversed = await reverseSupplierPayment(
      supplierId,
      payment._id,
      { reason: "Bank transfer bounced" },
      ownerUser,
      "127.0.0.1",
    );
    assert.equal(reversed.status, "reversed");
    assert.equal(db.supplierLedger.length, 4);
    assert.equal(db.supplierLedger[3].type, SupplierLedgerTypeEnum.SUPPLIER_PAYMENT_REVERSAL);
    assert.equal(db.supplierLedger[3].deltaMinor, 50_000);

    // Financial summary check so far: +100k - 25k - 50k + 50k = 75k payable
    const midSummary = computeSupplierLedgerSummary(db.supplierLedger);
    assert.equal(midSummary.outstandingPayableMinor, 75_000);

    // --- WORKFLOW 5: Purchase Cancellation (of an untouched approved purchase) ---
    const purchase2Id = oid();
    const purchase2ItemId = oid();
    db.purchases.push({
      _id: purchase2Id,
      ownerId,
      branchId,
      supplierId,
      invoiceNumber: "PUR-000002",
      status: PurchaseStatusEnum.DRAFT,
      totalMinor: 60_000,
      createdAt: new Date(),
    });
    db.purchaseItems.push({
      _id: purchase2ItemId,
      ownerId,
      purchaseInvoiceId: purchase2Id,
      medicineId,
      quantity: 6,
      bonusQuantity: 0,
      stripsPerPackSnapshot: 1,
      receivedBaseUnits: 6,
      unitPurchasePriceMinor: 10_000,
      effectiveUnitCostMinor: 10_000,
      lineNetTotalMinor: 60_000,
      sellingPriceMinor: 12_000,
      batchNumber: "B-002",
      expiryDate,
    });

    await approvePurchase(purchase2Id, ownerUser, "127.0.0.1");
    assert.equal(db.pharmacyStocks[0].availableQuantity, 15);

    const cancelled = await cancelPurchase(
      purchase2Id,
      { reason: "Duplicate supplier invoice" },
      ownerUser,
      "127.0.0.1",
    );
    assert.equal(cancelled.status, PurchaseStatusEnum.CANCELLED);
    assert.equal(db.pharmacyStocks[0].availableQuantity, 9);
    const cancelLedgerEntry = db.supplierLedger.find(
      (e) =>
        String(e.sourceId) === String(purchase2Id) &&
        e.type === SupplierLedgerTypeEnum.PURCHASE_CANCELLED,
    );
    assert.ok(cancelLedgerEntry);
    assert.equal(cancelLedgerEntry.deltaMinor, -60_000);

    // Final supplier payable remains 75k (purchase2 +60k and cancel -60k net to 0)
    const finalSummary = computeSupplierLedgerSummary(db.supplierLedger);
    assert.equal(finalSummary.outstandingPayableMinor, 75_000);
  });

  it("rolls back all 6 collections atomically when a failure occurs late in approvePurchase", async () => {
    activeHarness = createTransactionalHarness();
    const { db, injectNextActivityLogError } = activeHarness;

    const ownerId = oid();
    const userId = oid();
    const branchId = oid();
    const supplierId = oid();
    const medicineId = oid();
    const purchaseId = oid();
    const itemId = oid();

    const ownerUser = {
      _id: userId,
      ownerId,
      role: RoleEnum.OWNER,
      assignedBranchIds: [],
    };

    db.pharmacies.push({
      _id: branchId,
      ownerId,
      name: "Main Branch",
      status: BranchStatusEnum.ACTIVE,
    });
    db.settings.push({
      _id: oid(),
      scope: "tenant",
      ownerId,
      timezone: "Africa/Cairo",
      defaultMinStockThreshold: 5,
    });
    db.medicines.push({
      _id: medicineId,
      name: "Augmentin 1g",
      defaultSellingPriceMinor: 15_000,
    });
    db.purchases.push({
      _id: purchaseId,
      ownerId,
      branchId,
      supplierId,
      invoiceNumber: "PUR-ROLLBACK-1",
      status: PurchaseStatusEnum.DRAFT,
      totalMinor: 80_000,
      createdAt: new Date(),
    });
    db.purchaseItems.push({
      _id: itemId,
      ownerId,
      purchaseInvoiceId: purchaseId,
      medicineId,
      quantity: 8,
      bonusQuantity: 0,
      stripsPerPackSnapshot: 1,
      receivedBaseUnits: 8,
      unitPurchasePriceMinor: 10_000,
      effectiveUnitCostMinor: 10_000,
      lineNetTotalMinor: 80_000,
      sellingPriceMinor: 15_000,
      batchNumber: "B-RB-1",
      expiryDate: new Date(Date.now() + 365 * 86_400_000),
    });

    // Inject failure on the very last write inside the transaction (ActivityLogModel.create)
    injectNextActivityLogError(new Error("Simulated mid-transaction failure"));

    await assert.rejects(
      () => approvePurchase(purchaseId, ownerUser, "127.0.0.1"),
      /Simulated mid-transaction failure/,
    );

    // ALL 6 collections must be completely rolled back
    assert.equal(db.purchases[0].status, PurchaseStatusEnum.DRAFT);
    assert.equal(db.purchases[0].approvedAt, undefined);
    assert.equal(db.purchaseItems[0].createdBatchId, undefined);
    assert.equal(db.stockBatches.length, 0);
    assert.equal(db.pharmacyStocks.length, 0);
    assert.equal(db.stockMovements.length, 0);
    assert.equal(db.supplierLedger.length, 0);
    assert.equal(db.activityLogs.length, 0);
  });
});
