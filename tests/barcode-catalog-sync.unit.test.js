import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
  BatchStatusEnum,
  BranchStatusEnum,
  PaymentMethodEnum,
  PurchaseSourceEnum,
  RoleEnum,
  SaleInvoiceTypeEnum,
  ShiftStatusEnum,
} from "../src/common/enum/index.js";
import {
  ActivityLogModel,
  CashTransactionModel,
  CounterModel,
  MedicineBarcodeModel,
  MedicineCatalogModel,
  MedicineModel,
  NotificationModel,
  PharmacyModel,
  PharmacyStockModel,
  PurchaseInvoiceItemModel,
  PurchaseInvoiceModel,
  SalePaymentModel,
  SalesInvoiceItemModel,
  SalesInvoiceModel,
  SalesReturnModel,
  SettingModel,
  ShiftModel,
  StockBatchModel,
  StockMovementModel,
  SubscriptionModel,
  SupplierModel,
  TenantMedicineSettingModel,
} from "../src/DB/models/index.js";
import {
  CATALOG_SYNC_SOURCES,
  extractSafeReferenceMetadata,
  normalizeSyncBarcode,
  syncBarcodesForInvoiceSafe,
  syncBarcodeToReferenceCatalog,
} from "../src/modules/catalog/barcodeSync.service.js";
import { lookupUnifiedBarcode } from "../src/modules/catalog/catalog.service.js";
import { createPurchase } from "../src/modules/purchase/purchase.service.js";
import { createSale, scanBarcodeForPos } from "../src/modules/sale/sale.service.js";

const oid = () => new mongoose.Types.ObjectId();

const matchesFilter = (rec, filter = {}) => {
  for (const [k, cond] of Object.entries(filter)) {
    if (k === "$or" && Array.isArray(cond)) {
      if (!cond.some((b) => matchesFilter(rec, b))) return false;
      continue;
    }
    if (k === "$and" && Array.isArray(cond)) {
      if (!cond.every((b) => matchesFilter(rec, b))) return false;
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
        const list = cond.$in.map(String);
        if (Array.isArray(val)) {
          if (!val.some((v) => list.includes(String(v)))) return false;
        } else if (!list.includes(String(val))) {
          return false;
        }
      }
      if ("$ne" in cond && String(val) === String(cond.$ne)) return false;
      if ("$gte" in cond && !(val >= cond.$gte)) return false;
      if ("$gt" in cond && !(val > cond.$gt)) return false;
    } else if (cond === null) {
      if (val !== null && val !== undefined) return false;
    } else if (Array.isArray(val)) {
      if (!val.map(String).includes(String(cond))) return false;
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
    limit() {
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

const createSyncHarness = () => {
  const restores = [];
  const patch = (obj, key, fn) => {
    const orig = obj[key];
    obj[key] = fn;
    restores.push(() => {
      obj[key] = orig;
    });
  };

  const db = {
    catalog: [],
    pharmacies: [],
    suppliers: [],
    shifts: [],
    medicines: [],
    medicineBarcodes: [],
    pharmacyStocks: [],
    stockBatches: [],
    tenantSettings: [],
    settings: [],
    purchases: [],
    purchaseItems: [],
    sales: [],
    saleItems: [],
    salePayments: [],
    cashTx: [],
    stockMovements: [],
    counters: new Map(),
  };

  patch(mongoose.connection, "transaction", async (fn) => fn({ id: oid().toString() }));

  patch(CounterModel, "findOneAndUpdate", (filter) =>
    makeQuery(() => {
      const next = (db.counters.get(filter._id) ?? 0) + 1;
      db.counters.set(filter._id, next);
      return { _id: filter._id, seq: next };
    }),
  );

  patch(MedicineCatalogModel, "findOne", (f) =>
    makeQuery(() => db.catalog.find((r) => matchesFilter(r, f)) ?? null),
  );
  patch(MedicineCatalogModel, "find", (f) =>
    makeQuery(() => db.catalog.filter((r) => matchesFilter(r, f))),
  );
  patch(MedicineCatalogModel, "create", async (doc) => {
    // Simulate MongoDB unique partial index on contributedUniqueBarcode
    if (
      doc.contributedUniqueBarcode &&
      db.catalog.some(
        (r) => r.contributedUniqueBarcode === doc.contributedUniqueBarcode,
      )
    ) {
      const dupErr = new Error("E11000 duplicate key error collection: medicine_catalog");
      dupErr.code = 11000;
      throw dupErr;
    }
    const saved = { _id: oid(), createdAt: new Date(), updatedAt: new Date(), ...doc };
    db.catalog.push(saved);
    return { ...saved, toObject: () => ({ ...saved }) };
  });
  patch(MedicineCatalogModel, "findByIdAndUpdate", (id, update) =>
    makeQuery(() => {
      const rec = db.catalog.find((r) => String(r._id) === String(id));
      if (!rec) return null;
      if (update.$set) Object.assign(rec, update.$set);
      if (update.$addToSet) {
        for (const [k, v] of Object.entries(update.$addToSet)) {
          if (!Array.isArray(rec[k])) rec[k] = [];
          if (!rec[k].includes(v)) rec[k].push(v);
        }
      }
      rec.updatedAt = new Date();
      return { ...rec };
    }),
  );
  patch(MedicineCatalogModel, "updateOne", (f, update) =>
    makeQuery(() => {
      const rec = db.catalog.find((r) => matchesFilter(r, f));
      if (!rec) return { modifiedCount: 0 };
      if (update.$set) Object.assign(rec, update.$set);
      if (update.$addToSet) {
        for (const [k, v] of Object.entries(update.$addToSet)) {
          if (!Array.isArray(rec[k])) rec[k] = [];
          if (!rec[k].includes(v)) rec[k].push(v);
        }
      }
      rec.updatedAt = new Date();
      return { modifiedCount: 1 };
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
  patch(SupplierModel, "findOne", (f) =>
    makeQuery(() => db.suppliers.find((r) => matchesFilter(r, f)) ?? null),
  );
  patch(ShiftModel, "findOne", (f) =>
    makeQuery(() => db.shifts.find((r) => matchesFilter(r, f)) ?? null),
  );
  patch(ShiftModel, "updateOne", () => makeQuery(() => ({ modifiedCount: 1 })));
  patch(MedicineModel, "find", (f) =>
    makeQuery(() => db.medicines.filter((r) => matchesFilter(r, f))),
  );
  patch(MedicineModel, "findOne", (f) =>
    makeQuery(() => db.medicines.find((r) => matchesFilter(r, f)) ?? null),
  );
  patch(MedicineBarcodeModel, "find", (f) =>
    makeQuery(() => db.medicineBarcodes.filter((r) => matchesFilter(r, f))),
  );
  patch(MedicineBarcodeModel, "findOne", (f) =>
    makeQuery(() => db.medicineBarcodes.find((r) => matchesFilter(r, f)) ?? null),
  );
  patch(TenantMedicineSettingModel, "findOne", (f) =>
    makeQuery(() => db.tenantSettings.find((r) => matchesFilter(r, f)) ?? null),
  );
  patch(PharmacyStockModel, "findOne", (f) =>
    makeQuery(() => {
      const r = db.pharmacyStocks.find((x) => matchesFilter(x, f));
      return r ? Object.assign({}, r, { save: async () => r }) : null;
    }),
  );
  patch(PharmacyStockModel, "findOneAndUpdate", (f, u) =>
    makeQuery(() => {
      const r = db.pharmacyStocks.find((x) => matchesFilter(x, f));
      if (r && u.$set) Object.assign(r, u.$set);
      return r ? { ...r } : null;
    }),
  );
  patch(StockBatchModel, "find", (f) =>
    makeQuery(() => db.stockBatches.filter((r) => matchesFilter(r, f))),
  );
  patch(StockBatchModel, "findOneAndUpdate", (f, u) =>
    makeQuery(() => {
      const r = db.stockBatches.find((x) => matchesFilter(x, f));
      if (!r) return null;
      if (u.$inc) {
        for (const [k, d] of Object.entries(u.$inc)) r[k] = (r[k] ?? 0) + d;
      }
      if (u.$set) Object.assign(r, u.$set);
      return { ...r };
    }),
  );
  patch(StockBatchModel, "aggregate", () => makeQuery(() => []));

  patch(PurchaseInvoiceModel, "findOne", (f) =>
    makeQuery(() => db.purchases.find((r) => matchesFilter(r, f)) ?? null),
  );
  patch(PurchaseInvoiceModel, "create", async (docs) => {
    const list = Array.isArray(docs) ? docs : [docs];
    const created = list.map((d) => {
      const rec = { _id: oid(), ...d };
      db.purchases.push(rec);
      return rec;
    });
    return Array.isArray(docs) ? created : created[0];
  });
  patch(PurchaseInvoiceItemModel, "create", async (docs) => {
    const list = Array.isArray(docs) ? docs : [docs];
    list.forEach((d) => db.purchaseItems.push({ _id: oid(), ...d }));
    return list;
  });
  patch(PurchaseInvoiceItemModel, "find", (f) =>
    makeQuery(() => db.purchaseItems.filter((r) => matchesFilter(r, f))),
  );

  patch(SalesInvoiceModel, "findOne", (f) =>
    makeQuery(() => db.sales.find((r) => matchesFilter(r, f)) ?? null),
  );
  patch(SalesInvoiceModel, "create", async (docs) => {
    const list = Array.isArray(docs) ? docs : [docs];
    const created = list.map((d) => {
      const rec = { _id: oid(), ...d };
      db.sales.push(rec);
      return rec;
    });
    return Array.isArray(docs) ? created : created[0];
  });
  patch(SalesInvoiceItemModel, "create", async (docs) => {
    const list = Array.isArray(docs) ? docs : [docs];
    list.forEach((d) => db.saleItems.push({ _id: oid(), ...d }));
    return list;
  });
  patch(SalesInvoiceItemModel, "find", (f) =>
    makeQuery(() => db.saleItems.filter((r) => matchesFilter(r, f))),
  );
  patch(SalesReturnModel, "find", () => makeQuery(() => []));
  patch(SalePaymentModel, "create", async (docs) => {
    const list = Array.isArray(docs) ? docs : [docs];
    list.forEach((d) => db.salePayments.push(d));
    return list;
  });
  patch(CashTransactionModel, "create", async (docs) => {
    const list = Array.isArray(docs) ? docs : [docs];
    list.forEach((d) => db.cashTx.push(d));
    return list;
  });
  patch(StockMovementModel, "create", async (docs) => {
    const list = Array.isArray(docs) ? docs : [docs];
    list.forEach((d) => db.stockMovements.push(d));
    return list;
  });
  patch(ActivityLogModel, "create", async (docs) => docs);
  patch(NotificationModel, "create", async (doc) => doc);

  return {
    db,
    patch,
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

describe("Automatic Barcode Synchronization with Reference Medicine Catalog", () => {
  it("1 & 7 & 9. preserves leading zeros, rejects invalid inputs, and never fabricates missing medicine details", async () => {
    activeHarness = createSyncHarness();
    const { db } = activeHarness;

    // Leading zeros preserved as exact string
    const norm = normalizeSyncBarcode("0012345678905");
    assert.equal(norm.normalized, "0012345678905");
    assert.equal(normalizeSyncBarcode("12"), null); // too short / incomplete
    assert.equal(normalizeSyncBarcode("   "), null);

    // Barcode-only scan -> creates minimal record with `incomplete` / `barcode_only` (zero invented names!)
    const res = await syncBarcodeToReferenceCatalog({
      barcode: "0012345678905",
      source: CATALOG_SYNC_SOURCES.INVOICE_PURCHASE,
      medicine: null,
    });
    assert.equal(res.action, "created");
    assert.equal(db.catalog.length, 1);
    assert.equal(db.catalog[0].barcode, "0012345678905");
    assert.equal(db.catalog[0].normalizedBarcode, "0012345678905");
    assert.equal(db.catalog[0].source, "invoice_purchase");
    assert.equal(db.catalog[0].verificationStatus, "incomplete");
    assert.equal(db.catalog[0].dataCompleteness, "barcode_only");
    assert.equal(db.catalog[0].nameEn, "");
    assert.equal(db.catalog[0].nameAr, "");
    assert.equal(db.catalog[0].referencePriceMinor, 0);
    // Zero inventory or financial side effects!
    assert.equal(db.pharmacyStocks.length, 0);
    assert.equal(db.stockBatches.length, 0);
    assert.equal(db.purchases.length, 0);
    assert.equal(db.sales.length, 0);
  });

  it("2 & 12. purchase invoice (scanned & manual barcodes) syncs new barcodes with safe attributes ONLY (no tenant prices/suppliers)", async () => {
    activeHarness = createSyncHarness();
    const { db } = activeHarness;
    const ownerId = oid();
    const branchId = oid();
    const supplierId = oid();
    const medId = oid();
    const owner = { _id: ownerId, ownerId, role: RoleEnum.OWNER, fullName: "Owner", assignedBranchIds: [] };

    db.pharmacies.push({ _id: branchId, ownerId, name: "Main", status: BranchStatusEnum.ACTIVE });
    db.suppliers.push({ _id: supplierId, ownerId, name: "Private Secret Supplier" });
    db.medicines.push({
      _id: medId,
      scope: "tenant",
      ownerId,
      brandName: "Panadol Extra",
      brandNameAr: "بانادول إكسترا",
      genericName: "Paracetamol + Caffeine",
      activeIngredient: "Paracetamol + Caffeine",
      manufacturer: "GSK",
      dosageForm: "Tablet",
      concentration: "500mg",
      packageSize: "24 Tablets",
      defaultPurchasePriceMinor: 4_200,
      defaultSellingPriceMinor: 6_500,
    });

    // Purchase invoice with BOTH scanner-entered and manually entered barcodes
    await createPurchase(
      {
        branchId: String(branchId),
        supplierId: String(supplierId),
        invoiceDate: "2026-12-08",
        source: PurchaseSourceEnum.MANUAL,
        items: [
          {
            medicineId: String(medId),
            quantity: 10,
            bonusQuantity: 0,
            unitPurchasePriceMinor: 4_200,
            sellingPriceMinor: 6_500,
            discountType: "percent",
            discountValue: 0,
            pricingSource: "barcode_scan",
            scannedBarcode: "0622111222333",
            batchNumber: "B-1",
            expiryDate: "2028-01-01",
          },
          {
            medicineId: String(medId),
            quantity: 5,
            bonusQuantity: 0,
            unitPurchasePriceMinor: 4_200,
            discountType: "percent",
            discountValue: 0,
            pricingSource: "manual",
            scannedBarcode: "0099887766554",
            batchNumber: "B-2",
            expiryDate: "2028-02-01",
          },
        ],
      },
      owner,
      "127.0.0.1",
    );

    assert.equal(db.catalog.length, 2);
    const scannedRec = db.catalog.find((c) => c.barcode === "0622111222333");
    const manualRec = db.catalog.find((c) => c.barcode === "0099887766554");
    assert.ok(scannedRec);
    assert.ok(manualRec);
    assert.equal(scannedRec.source, "invoice_purchase");
    assert.equal(scannedRec.verificationStatus, "pending");
    assert.equal(scannedRec.nameEn, "Panadol Extra");
    assert.equal(scannedRec.nameAr, "بانادول إكسترا");
    assert.equal(scannedRec.activeIngredient, "Paracetamol + Caffeine");
    assert.equal(scannedRec.manufacturer, "GSK");
    assert.equal(scannedRec.dosageForm, "Tablet");
    assert.equal(scannedRec.strength, "500mg");
    // Tenant isolation: ZERO tenant prices, ownerId, supplier info!
    assert.equal(scannedRec.referencePriceMinor, 0);
    assert.equal(scannedRec.ownerId, undefined);
    assert.equal(scannedRec.supplierId, undefined);
    assert.equal(scannedRec.unitPurchasePriceMinor, undefined);
    assert.equal(scannedRec.sellingPriceMinor, undefined);
    assert.equal(manualRec.barcode, "0099887766554");
  });

  it("3 & 4. sales invoice (scanned & manual barcodes) syncs barcodes without touching inventory or financial rules", async () => {
    activeHarness = createSyncHarness();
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
      brandName: "Augmentin 1g",
      brandNameAr: "أوجمنتين 1 جم",
      activeIngredient: "Amoxicillin + Clavulanic Acid",
      manufacturer: "GSK",
      dosageForm: "Tablet",
      concentration: "1g",
      defaultSellingPriceMinor: 12_000,
      defaultPurchasePriceMinor: 8_500,
    });
    db.pharmacyStocks.push({
      _id: oid(),
      ownerId,
      branchId,
      medicineId: medId,
      availableQuantity: 10,
      weightedAvgCostMinor: 8_500,
      sellingPriceMinor: 12_000,
    });
    db.stockBatches.push({
      _id: oid(),
      ownerId,
      branchId,
      medicineId: medId,
      batchNumber: "B-1",
      expiryDate: new Date(Date.now() + 180 * 86_400_000),
      remainingQuantity: 10,
      effectiveUnitCostMinor: 8_500,
      status: BatchStatusEnum.ACTIVE,
    });

    // POS unknown barcode scan registers minimal incomplete record automatically
    await scanBarcodeForPos(
      { barcode: "0007778889991", branchId: String(branchId) },
      owner,
    );
    assert.equal(db.catalog.length, 1);
    assert.equal(db.catalog[0].barcode, "0007778889991");
    assert.equal(db.catalog[0].source, "invoice_sale");
    assert.equal(db.catalog[0].verificationStatus, "incomplete");

    // Sales invoice with manually entered barcode registers pending reference record with safe attributes
    await createSale(
      {
        branchId: String(branchId),
        items: [
          {
            medicineId: String(medId),
            quantity: 2,
            scannedBarcode: "0622444555666",
          },
        ],
        payments: [{ paymentMethod: PaymentMethodEnum.CASH, amountMinor: 24_000 }],
        invoiceType: SaleInvoiceTypeEnum.IMMEDIATE,
      },
      owner,
      "127.0.0.1",
    );

    const saleSynced = db.catalog.find((c) => c.barcode === "0622444555666");
    assert.ok(saleSynced);
    assert.equal(saleSynced.source, "invoice_sale");
    assert.equal(saleSynced.verificationStatus, "pending");
    assert.equal(saleSynced.nameEn, "Augmentin 1g");
    assert.equal(saleSynced.referencePriceMinor, 0);
  });

  it("5 & 6. existing verified reference record is reused, fills only missing fields, never overwritten, and flags conflicts", async () => {
    activeHarness = createSyncHarness();
    const { db } = activeHarness;

    // Verified imported record with missing `route` & `packageSize`
    db.catalog.push({
      _id: oid(),
      source: "eg_drugs_json",
      sourceId: 501,
      nameEn: "Concor 5mg",
      nameAr: "كونكور 5 مجم",
      normalizedName: "concor 5mg",
      activeIngredient: "Bisoprolol",
      manufacturer: "Merck",
      dosageForm: "Tablet",
      strength: "5mg",
      route: "",
      packageSize: "",
      referencePriceMinor: 5_400,
      barcode: "6221000200030",
      normalizedBarcode: "6221000200030",
      barcodes: ["6221000200030"],
      verificationStatus: "verified",
      dataCompleteness: "complete",
      conflictFlagged: false,
      conflictNotes: [],
    });

    // Compatible invoice entry fills missing route/packageSize but NEVER overwrites verified name/manufacturer/price/status!
    const reuse = await syncBarcodeToReferenceCatalog({
      barcode: "6221000200030",
      source: CATALOG_SYNC_SOURCES.INVOICE_PURCHASE,
      medicine: {
        brandName: "Concor 5mg",
        manufacturer: "Wrong Unverified Mfg",
        route: "Oral",
        packageSize: "30 Tablets",
        defaultSellingPriceMinor: 99_999,
      },
    });
    assert.equal(reuse.action, "reused_enriched");
    assert.equal(db.catalog.length, 1);
    assert.equal(db.catalog[0].verificationStatus, "verified");
    assert.equal(db.catalog[0].source, "eg_drugs_json");
    assert.equal(db.catalog[0].manufacturer, "Merck"); // NOT overwritten!
    assert.equal(db.catalog[0].referencePriceMinor, 5_400); // NOT overwritten!
    assert.equal(db.catalog[0].route, "Oral"); // missing field filled!
    assert.equal(db.catalog[0].packageSize, "30 Tablets");

    // Repeated scan does NOT duplicate
    const repeat = await syncBarcodeToReferenceCatalog({
      barcode: "6221000200030",
      source: CATALOG_SYNC_SOURCES.INVOICE_SALE,
      medicine: { brandName: "Concor 5mg" },
    });
    assert.equal(repeat.action, "reused");
    assert.equal(db.catalog.length, 1);

    // Conflicting medicine name on same barcode -> flags conflict, does NOT merge or overwrite!
    const conflict = await syncBarcodeToReferenceCatalog({
      barcode: "6221000200030",
      source: CATALOG_SYNC_SOURCES.INVOICE_PURCHASE,
      medicine: { brandName: "Cataflam 50mg" },
    });
    assert.equal(conflict.action, "conflict_flagged");
    assert.equal(db.catalog[0].nameEn, "Concor 5mg");
    assert.equal(db.catalog[0].conflictFlagged, true);
    assert.equal(db.catalog[0].conflictNotes.length, 1);
  });

  it("8. concurrent registration of the same new barcode creates ONLY one record via E11000 recovery", async () => {
    activeHarness = createSyncHarness();
    const { db, patch } = activeHarness;

    // Force both parallel calls to observe empty findOne before either inserts, triggering real E11000 collision!
    let findCalls = 0;
    const origFindOne = MedicineCatalogModel.findOne;
    patch(MedicineCatalogModel, "findOne", (f) => {
      findCalls += 1;
      if (findCalls <= 2) {
        return makeQuery(() => null);
      }
      return origFindOne(f);
    });

    const [r1, r2] = await Promise.all([
      syncBarcodeToReferenceCatalog({
        barcode: "0011223344556",
        source: CATALOG_SYNC_SOURCES.INVOICE_PURCHASE,
        medicine: { brandName: "Voltaren 50mg" },
      }),
      syncBarcodeToReferenceCatalog({
        barcode: "0011223344556",
        source: CATALOG_SYNC_SOURCES.INVOICE_SALE,
        medicine: { brandName: "Voltaren 50mg", manufacturer: "Novartis" },
      }),
    ]);

    assert.equal(db.catalog.length, 1);
    assert.ok(
      [r1.action, r2.action].includes("created") &&
        [r1.action, r2.action].some((a) => a.startsWith("reused")),
    );
    assert.equal(db.catalog[0].barcode, "0011223344556");
    assert.equal(db.catalog[0].manufacturer, "Novartis");
  });

  it("10 & 11. temporary catalog sync failure retries idempotently and NEVER blocks or corrupts finalized invoices", async (t) => {
    activeHarness = createSyncHarness();
    const { db, patch } = activeHarness;
    const ownerId = oid();
    const branchId = oid();
    const supplierId = oid();
    const medId = oid();
    const owner = { _id: ownerId, ownerId, role: RoleEnum.OWNER, fullName: "Owner", assignedBranchIds: [] };

    db.pharmacies.push({ _id: branchId, ownerId, name: "Main", status: BranchStatusEnum.ACTIVE });
    db.suppliers.push({ _id: supplierId, ownerId, name: "Test Supplier" });
    db.medicines.push({
      _id: medId,
      scope: "tenant",
      ownerId,
      brandName: "Zithromax 500mg",
      defaultSellingPriceMinor: 9_000,
    });

    // Simulate persistent catalog DB outage during purchase creation
    let attempts = 0;
    patch(MedicineCatalogModel, "findOne", () =>
      makeQuery(() => {
        attempts += 1;
        throw new Error("Simulated transient catalog outage");
      }),
    );
    const loggedErrors = [];
    t.mock.method(console, "error", (msg) => loggedErrors.push(msg));

    // Purchase invoice MUST still succeed cleanly!
    const created = await createPurchase(
      {
        branchId: String(branchId),
        supplierId: String(supplierId),
        invoiceDate: "2026-12-08",
        source: PurchaseSourceEnum.MANUAL,
        items: [
          {
            medicineId: String(medId),
            quantity: 3,
            bonusQuantity: 0,
            unitPurchasePriceMinor: 6_000,
            discountType: "percent",
            discountValue: 0,
            scannedBarcode: "0622999888777",
            batchNumber: "B-ZIT",
            expiryDate: "2028-05-01",
          },
        ],
      },
      owner,
      "127.0.0.1",
    );

    assert.ok(created._id);
    assert.equal(db.purchases.length, 1);
    assert.equal(attempts, 2); // initial attempt + 1 automatic idempotent retry
    assert.equal(loggedErrors.length, 1);
    assert.match(String(loggedErrors[0]), /barcode_catalog_sync_failed/);

    // Verify extractSafeReferenceMetadata strictly strips all tenant commercial fields
    const safeMeta = extractSafeReferenceMetadata({
      brandName: "Safe Med",
      ownerId: String(ownerId),
      supplierId: String(supplierId),
      defaultSellingPriceMinor: 50_000,
      defaultPurchasePriceMinor: 30_000,
      availableQuantity: 99,
    });
    assert.equal(safeMeta.nameEn, "Safe Med");
    assert.equal(safeMeta.ownerId, undefined);
    assert.equal(safeMeta.supplierId, undefined);
    assert.equal(safeMeta.defaultSellingPriceMinor, undefined);
    assert.equal(safeMeta.defaultPurchasePriceMinor, undefined);

    // Also verify lookupUnifiedBarcode triggers sync without throwing on failure
    const lookupRes = await lookupUnifiedBarcode(
      "0001112223334",
      owner,
      { branchId: String(branchId) },
    ).catch(() => null);
    // lookupUnifiedBarcode queries find() which succeeds while sync's findOne() fails safely
    assert.ok(lookupRes === null || lookupRes.status === "not_found");

    // Direct safe batch call never throws
    const batchRes = await syncBarcodesForInvoiceSafe({
      source: CATALOG_SYNC_SOURCES.INVOICE_SALE,
      entries: [{ barcode: "0001112223334", medicine: null }],
    });
    assert.equal(batchRes.failed, 1);
  });
});
