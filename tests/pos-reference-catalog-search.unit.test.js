import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
  BranchStatusEnum,
  MedicineStatusEnum,
  RoleEnum,
} from "../src/common/enum/index.js";
import {
  MedicineBarcodeModel,
  MedicineCatalogModel,
  MedicineModel,
  PharmacyModel,
  PharmacyStockModel,
  SettingModel,
  StockBatchModel,
  TenantMedicineSettingModel,
} from "../src/DB/models/index.js";
import { searchBarcodesByPrefix } from "../src/modules/medicine/barcodeSearch.service.js";
import {
  clearReferenceCatalogSearchCache,
  smartPosMedicineSearch,
} from "../src/modules/sale/posSmartSearch.service.js";

const oid = () => new mongoose.Types.ObjectId();

const matchesCondition = (val, cond) => {
  if (cond instanceof RegExp) {
    if (Array.isArray(val)) return val.some((v) => cond.test(String(v ?? "")));
    return cond.test(String(val ?? ""));
  }
  if (
    cond &&
    typeof cond === "object" &&
    !(cond instanceof mongoose.Types.ObjectId) &&
    !(cond instanceof Date)
  ) {
    if ("$in" in cond) {
      const set = new Set(cond.$in.map(String));
      if (Array.isArray(val)) return val.some((v) => set.has(String(v)));
      return set.has(String(val));
    }
    if ("$nin" in cond) {
      const set = new Set(cond.$nin.map(String));
      return !set.has(String(val));
    }
    if ("$ne" in cond) {
      return String(val) !== String(cond.$ne);
    }
    if ("$gt" in cond) return val > cond.$gt;
    if ("$gte" in cond) return val >= cond.$gte;
    if ("$lt" in cond) return val < cond.$lt;
    if ("$lte" in cond) return val <= cond.$lte;
    return true;
  }
  if (cond === null) return val === null || val === undefined;
  if (Array.isArray(val)) return val.some((v) => String(v) === String(cond));
  return String(val) === String(cond);
};

const matchesFilter = (doc, filter = {}) => {
  for (const [key, cond] of Object.entries(filter)) {
    if (key === "$or" && Array.isArray(cond)) {
      if (!cond.some((sub) => matchesFilter(doc, sub))) return false;
      continue;
    }
    if (key === "$and" && Array.isArray(cond)) {
      if (!cond.every((sub) => matchesFilter(doc, sub))) return false;
      continue;
    }
    if (!matchesCondition(doc[key], cond)) return false;
  }
  return true;
};

const makeChain = (rows, { onResolve } = {}) => {
  let cap = rows.length;
  let populateField = null;
  const resolveRows = () => {
    const sliced = rows.slice(0, cap);
    return onResolve ? onResolve(sliced, { populateField }) : sliced;
  };
  const q = {
    session() {
      return q;
    },
    setOptions() {
      return q;
    },
    select() {
      return q;
    },
    populate(field) {
      populateField = field;
      return q;
    },
    sort() {
      return q;
    },
    limit(n) {
      if (typeof n === "number") cap = n;
      return q;
    },
    lean() {
      return Promise.resolve(resolveRows());
    },
    then(onFulfilled, onRejected) {
      return Promise.resolve(resolveRows()).then(onFulfilled, onRejected);
    },
  };
  return q;
};

/**
 * Mirrors REAL Mongoose `Query.prototype.cast(MedicineCatalogModel)` behavior
 * including `strictQuery: true` vs `.setOptions({ strictQuery: false })` so
 * legacy production `eg_drugs.json` field filtering is tested authentically.
 */
const makeMongooseCatalogFindChain = (origFind, filter, catalog) => {
  const realQuery = origFind.call(MedicineCatalogModel, filter);
  let cap = catalog.length;
  const run = () => {
    realQuery.cast(MedicineCatalogModel);
    const castFilter = realQuery.getFilter();
    return catalog.filter((c) => matchesFilter(c, castFilter)).slice(0, cap);
  };
  const q = {
    setOptions(opts) {
      realQuery.setOptions(opts);
      return q;
    },
    select(sel) {
      realQuery.select(sel);
      return q;
    },
    sort(s) {
      realQuery.sort(s);
      return q;
    },
    limit(n) {
      if (typeof n === "number") cap = n;
      return q;
    },
    lean() {
      return Promise.resolve(run());
    },
    then(onFulfilled, onRejected) {
      return Promise.resolve(run()).then(onFulfilled, onRejected);
    },
  };
  return q;
};

const originals = [];
const stub = (obj, method, fn) => {
  originals.push([obj, method, obj[method]]);
  obj[method] = fn;
};

afterEach(() => {
  while (originals.length) {
    const [obj, method, orig] = originals.pop();
    obj[method] = orig;
  }
  clearReferenceCatalogSearchCache();
});

const setupStore = ({
  ownerId,
  branchId,
  extraBranches = [],
  medicines = [],
  barcodes = [],
  stocks = [],
  batches = [],
  catalog = [],
}) => {
  const branches = [
    {
      _id: branchId,
      ownerId,
      name: "Main Branch",
      status: BranchStatusEnum.ACTIVE,
    },
    ...extraBranches,
  ];
  const medById = new Map(medicines.map((m) => [String(m._id), m]));

  stub(PharmacyModel, "findById", (id) => {
    const matched = branches.filter((b) => String(b._id) === String(id));
    const q = {
      session() {
        return q;
      },
      select() {
        return q;
      },
      lean() {
        return Promise.resolve(matched[0] ?? null);
      },
      then(onFulfilled, onRejected) {
        return Promise.resolve(matched[0] ?? null).then(onFulfilled, onRejected);
      },
    };
    return q;
  });
  stub(PharmacyModel, "findOne", (filter) => {
    const matched = branches.filter((b) => matchesFilter(b, filter));
    const q = {
      session() {
        return q;
      },
      select() {
        return q;
      },
      lean() {
        return Promise.resolve(matched[0] ?? null);
      },
      then(onFulfilled, onRejected) {
        return Promise.resolve(matched[0] ?? null).then(onFulfilled, onRejected);
      },
    };
    return q;
  });
  stub(PharmacyModel, "find", (filter) =>
    makeChain(branches.filter((b) => matchesFilter(b, filter))),
  );
  stub(MedicineModel, "find", (filter) =>
    makeChain(medicines.filter((m) => matchesFilter(m, filter))),
  );
  stub(MedicineBarcodeModel, "find", (filter) =>
    makeChain(barcodes.filter((b) => matchesFilter(b, filter))),
  );
  stub(PharmacyStockModel, "find", (filter) =>
    makeChain(
      stocks.filter((s) => matchesFilter(s, filter)),
      {
        onResolve: (list, { populateField }) =>
          populateField === "medicineId"
            ? list.map((s) => ({
                ...s,
                medicineId: medById.get(String(s.medicineId)) ?? s.medicineId,
              }))
            : list,
      },
    ),
  );
  stub(PharmacyStockModel, "aggregate", () => Promise.resolve([]));
  stub(StockBatchModel, "aggregate", () => Promise.resolve([]));
  stub(StockBatchModel, "find", (filter) =>
    makeChain(batches.filter((b) => matchesFilter(b, filter))),
  );
  stub(TenantMedicineSettingModel, "find", () => makeChain([]));
  stub(SettingModel, "findOne", () => {
    const doc = { ownerId, timezone: "Africa/Cairo", posNearExpiryAlertDays: 90 };
    const q = {
      session() {
        return q;
      },
      select() {
        return q;
      },
      lean() {
        return Promise.resolve(doc);
      },
      then(onFulfilled, onRejected) {
        return Promise.resolve(doc).then(onFulfilled, onRejected);
      },
    };
    return q;
  });
  const origCatalogFind = MedicineCatalogModel.find;
  stub(MedicineCatalogModel, "find", (filter) =>
    makeMongooseCatalogFindChain(origCatalogFind, filter, catalog),
  );

  // Guard: search MUST NEVER mutate tenant medicines or inventory
  let mutationCalled = false;
  for (const [model, method] of [
    [MedicineModel, "create"],
    [MedicineModel, "insertMany"],
    [MedicineModel, "findOneAndUpdate"],
    [PharmacyStockModel, "create"],
    [PharmacyStockModel, "updateOne"],
    [PharmacyStockModel, "findOneAndUpdate"],
  ]) {
    stub(model, method, () => {
      mutationCalled = true;
      throw new Error(`Unexpected mutation ${model.modelName}.${method}`);
    });
  }

  return { wasMutated: () => mutationCalled };
};

describe("Sales Invoice POS Search — Shared Reference Medicine Catalog Inclusion", () => {
  const ownerId = oid();
  const branchId = oid();
  const staffUser = {
    _id: oid(),
    ownerId,
    role: RoleEnum.STAFF,
    assignedBranchIds: [String(branchId)],
    permissions: { canCreateSales: true, canSearchCrossBranch: false },
  };

  const refOnlyDoc = {
    _id: oid(),
    source: "eg_drugs_json",
    sourceId: 9001,
    nameEn: "Augmentin 1g Film Coated Tablets",
    nameAr: "أوجمنتين 1 جم أقراص",
    normalizedName: "augmentin 1g film coated tablets",
    activeIngredient: "Amoxicillin + Clavulanic Acid",
    strength: "1g",
    dosageForm: "Tablet",
    manufacturer: "GSK",
    referencePriceMinor: 12500,
    barcode: "6221010555999",
    normalizedBarcode: "6221010555999",
    barcodes: ["6221010555999"],
    isStripBased: true,
    stripsPerPack: 2,
    packagingType: "pack_with_strips",
  };

  it("returns unstocked reference-catalog medicine when searching by exact barcode, leading-zero variant, and partial barcode prefix", async () => {
    const store = setupStore({
      ownerId,
      branchId,
      medicines: [],
      stocks: [],
      catalog: [refOnlyDoc],
    });

    for (const q of ["6221010555999", "06221010555999", "62210105"]) {
      clearReferenceCatalogSearchCache();
      const res = await smartPosMedicineSearch({ q, branchId }, staffUser);

      assert.equal(res.catalogSearched, true);
      assert.equal(res.exactInBranch.length, 0);
      assert.equal(res.outOfStockInBranch.length, 0);
      assert.equal(res.referenceOnly.length, 1, `Expected reference hit for barcode query ${q}`);
      assert.equal(res.referenceOnly[0].catalogId, String(refOnlyDoc._id));
      assert.equal(res.referenceOnly[0].nameEn, refOnlyDoc.nameEn);
      assert.equal(res.referenceOnly[0].nameAr, refOnlyDoc.nameAr);
      assert.equal(res.referenceOnly[0].activeIngredient, refOnlyDoc.activeIngredient);
      assert.equal(res.referenceOnly[0].barcode, "6221010555999");
      assert.equal(res.referenceOnly[0].referencePriceMinor, 12500);
      assert.equal(res.referenceOnly[0].matchType, "reference_only");
      assert.equal(res.referenceOnly[0].inStock, false);
      assert.equal(res.referenceOnly[0].sellable, false);
    }

    assert.equal(store.wasMutated(), false);
  });

  it("returns unstocked reference-catalog medicine when searching by exact or partial Arabic and English names (including Arabic normalization & mojibake)", async () => {
    const mojibakeArabic = Buffer.from("سيفترياكسون 1 جم فيال", "utf8").toString(
      "latin1",
    );
    const mojibakeCatalogDoc = {
      _id: oid(),
      source: "eg_drugs_json",
      sourceId: 9010,
      name: "Nercefaxon 1 gm IV Vial",
      arabic: mojibakeArabic,
      active: "Ceftriaxone",
      company: "Badr Pharma",
      price: "56",
      units: "1",
      barcode: "6222018600025",
    };

    const companyNoiseDocs = Array.from({ length: 15 }, (_, idx) => ({
      _id: oid(),
      source: "eg_drugs_json",
      sourceId: 9100 + idx,
      nameEn: `Unrelated Drug ${idx}`,
      nameAr: `دواء مختلف ${idx}`,
      normalizedName: `unrelated drug ${idx}`,
      activeIngredient: "Other",
      manufacturer: "Augmentin Partner Company",
      company: "Augmentin Partner Company",
      referencePriceMinor: 2000,
    }));

    const store = setupStore({
      ownerId,
      branchId,
      medicines: [],
      stocks: [],
      catalog: [...companyNoiseDocs, refOnlyDoc, mojibakeCatalogDoc],
    });

    // Full & partial English and Arabic name searches (including Alef without hamza "اوجمن")
    for (const q of [
      "Augmentin",
      "Augm",
      "augmentin 1g",
      "أوجمنتين",
      "اوجمن",
      "أوجمنتين 1",
      "Clavulanic Acid",
    ]) {
      clearReferenceCatalogSearchCache();
      const res = await smartPosMedicineSearch({ q, branchId }, staffUser);

      assert.equal(res.catalogSearched, true);
      assert.ok(
        res.referenceOnly.length >= 1,
        `Expected reference hit for query "${q}"`,
      );
      assert.equal(
        res.referenceOnly[0].nameEn,
        refOnlyDoc.nameEn,
        `Expected direct name match "${refOnlyDoc.nameEn}" ranked first for query "${q}"`,
      );
      assert.equal(res.referenceOnly[0].nameAr, refOnlyDoc.nameAr);
      assert.equal(res.referenceOnly[0].sellable, false);
      assert.equal(res.referenceOnly[0].inStock, false);
    }

    // Partial Arabic search against raw legacy mojibake production record
    clearReferenceCatalogSearchCache();
    const mojibakeRes = await smartPosMedicineSearch(
      { q: "سيفترياك", branchId },
      staffUser,
    );
    assert.equal(mojibakeRes.referenceOnly.length, 1);
    assert.equal(mojibakeRes.referenceOnly[0].nameEn, "Nercefaxon 1 gm IV Vial");
    assert.equal(mojibakeRes.referenceOnly[0].nameAr, "سيفترياكسون 1 جم فيال");
    assert.equal(mojibakeRes.referenceOnly[0].sellable, false);

    assert.equal(store.wasMutated(), false);
  });

  it("deduplicates medicines present in both pharmacy catalog (in-stock or out-of-stock) and reference catalog by catalogRefId, EN name, and AR name", async () => {
    const linkedCatalogId = oid();
    const oosCatalogId = oid();
    const arabicMatchedCatalogId = oid();
    const unregisteredCatalogId = oid();

    const pharmacyMeds = [
      {
        _id: oid(),
        scope: "tenant",
        ownerId,
        status: MedicineStatusEnum.ACTIVE,
        catalogRefId: linkedCatalogId,
        brandName: "Panadol Advance",
        brandNameAr: "بانادول أدفانس",
        activeIngredient: "Paracetamol",
        defaultSellingPriceMinor: 4000,
      },
      {
        _id: oid(),
        scope: "tenant",
        ownerId,
        status: MedicineStatusEnum.ACTIVE,
        catalogRefId: oosCatalogId,
        brandName: "Panadol Cold & Flu",
        brandNameAr: "بانادول كولد أند فلو",
        activeIngredient: "Paracetamol",
        defaultSellingPriceMinor: 4500,
      },
      {
        _id: oid(),
        scope: "tenant",
        ownerId,
        status: MedicineStatusEnum.ACTIVE,
        catalogRefId: null,
        brandName: "Local Panadol Sinus Label",
        brandNameAr: "بانادول ساينس",
        activeIngredient: "Paracetamol",
        defaultSellingPriceMinor: 5000,
      },
    ];

    const stocks = [
      // Only Panadol Advance is in stock; Panadol Cold & Flu + Sinus have 0 stock
      {
        _id: oid(),
        ownerId,
        branchId,
        medicineId: pharmacyMeds[0]._id,
        availableQuantity: 8,
        sellingPriceMinor: 4000,
      },
    ];

    const catalog = [
      {
        _id: linkedCatalogId,
        source: "eg_drugs_json",
        sourceId: 9201,
        nameEn: "Panadol Advance",
        nameAr: "بانادول أدفانس",
        normalizedName: "panadol advance",
        activeIngredient: "Paracetamol",
        referencePriceMinor: 4000,
      },
      {
        _id: oosCatalogId,
        source: "eg_drugs_json",
        sourceId: 9202,
        nameEn: "Panadol Cold & Flu",
        nameAr: "بانادول كولد أند فلو",
        normalizedName: "panadol cold & flu",
        activeIngredient: "Paracetamol",
        referencePriceMinor: 4500,
      },
      {
        _id: arabicMatchedCatalogId,
        source: "eg_drugs_json",
        sourceId: 9203,
        nameEn: "Panadol Sinus Tablets",
        nameAr: "بانادول ساينس",
        normalizedName: "panadol sinus tablets",
        activeIngredient: "Paracetamol + Pseudoephedrine",
        referencePriceMinor: 5000,
      },
      {
        _id: unregisteredCatalogId,
        source: "eg_drugs_json",
        sourceId: 9204,
        nameEn: "Panadol Migraine",
        nameAr: "بانادول مايجرين",
        normalizedName: "panadol migraine",
        activeIngredient: "Paracetamol + Aspirin + Caffeine",
        referencePriceMinor: 7200,
      },
    ];

    const store = setupStore({
      ownerId,
      branchId,
      medicines: pharmacyMeds,
      stocks,
      catalog,
    });

    const res = await smartPosMedicineSearch({ q: "بانادول", branchId }, staffUser);

    assert.equal(res.exactInBranch.length, 1);
    assert.equal(res.exactInBranch[0].brandName, "Panadol Advance");
    assert.equal(res.outOfStockInBranch.length, 2);
    // ONLY Panadol Migraine (not in pharmacy catalog at all) appears in referenceOnly — zero duplicates!
    assert.equal(res.referenceOnly.length, 1);
    assert.equal(res.referenceOnly[0].catalogId, String(unregisteredCatalogId));
    assert.equal(res.referenceOnly[0].nameEn, "Panadol Migraine");
    assert.equal(res.referenceOnly[0].nameAr, "بانادول مايجرين");
    assert.equal(store.wasMutated(), false);
  });

  it("enforces strict tenant and branch isolation during reference-catalog name search", async () => {
    const otherOwnerId = oid();
    const unassignedBranchId = oid();

    const otherTenantMed = {
      _id: oid(),
      scope: "tenant",
      ownerId: otherOwnerId,
      status: MedicineStatusEnum.ACTIVE,
      brandName: "Augmentin 1g Private Tenant B",
      brandNameAr: "أوجمنتين خاص بفرع آخر",
      activeIngredient: "Amoxicillin + Clavulanic Acid",
      defaultSellingPriceMinor: 99999,
    };

    const store = setupStore({
      ownerId,
      branchId,
      medicines: [otherTenantMed],
      stocks: [
        {
          _id: oid(),
          ownerId: otherOwnerId,
          branchId: unassignedBranchId,
          medicineId: otherTenantMed._id,
          availableQuantity: 50,
          sellingPriceMinor: 99999,
        },
      ],
      catalog: [refOnlyDoc],
    });

    // Tenant A NEVER sees Tenant B's medicine or stock — only the shared read-only reference catalog entry
    const res = await smartPosMedicineSearch({ q: "Augmentin", branchId }, staffUser);
    assert.equal(res.exactInBranch.length, 0);
    assert.equal(res.outOfStockInBranch.length, 0);
    assert.equal(res.referenceOnly.length, 1);
    assert.equal(res.referenceOnly[0].nameEn, refOnlyDoc.nameEn);
    assert.equal(res.referenceOnly[0].referencePriceMinor, 12500);

    // Staff attempting to search an unassigned branch is strictly blocked with 403
    await assert.rejects(
      () =>
        smartPosMedicineSearch(
          { q: "Augmentin", branchId: unassignedBranchId },
          staffUser,
        ),
      (err) => err?.cause?.status === 403,
    );
    assert.equal(store.wasMutated(), false);
  });

  it("still includes unstocked reference-catalog medicines even when 3+ in-stock exactInBranch matches exist", async () => {
    const stockedMeds = [1, 2, 3].map((idx) => ({
      _id: oid(),
      scope: "tenant",
      ownerId,
      status: MedicineStatusEnum.ACTIVE,
      brandName: `Panadol Stocked ${idx}`,
      brandNameAr: `بانادول متوفر ${idx}`,
      activeIngredient: "Paracetamol",
      concentration: "500mg",
      dosageForm: "Tablet",
      barcode: `622999000000${idx}`,
      defaultSellingPriceMinor: 3000,
    }));

    const stocks = stockedMeds.map((m) => ({
      _id: oid(),
      ownerId,
      branchId,
      medicineId: m._id,
      availableQuantity: 10,
      sellingPriceMinor: 3000,
    }));

    const unstockedRef = {
      _id: oid(),
      source: "eg_drugs_json",
      sourceId: 9002,
      nameEn: "Panadol Night 500mg",
      nameAr: "بانادول نايت",
      normalizedName: "panadol night 500mg",
      activeIngredient: "Paracetamol + Diphenhydramine",
      strength: "500mg",
      dosageForm: "Tablet",
      manufacturer: "GSK",
      referencePriceMinor: 6800,
      barcode: "6221010888777",
      barcodes: ["6221010888777"],
    };

    const stockedRefDuplicate = {
      _id: oid(),
      source: "eg_drugs_json",
      sourceId: 9003,
      nameEn: "Panadol Stocked 1",
      nameAr: "بانادول متوفر 1",
      normalizedName: "panadol stocked 1",
      activeIngredient: "Paracetamol",
      barcode: "6229990000001",
      barcodes: ["6229990000001"],
    };

    const store = setupStore({
      ownerId,
      branchId,
      medicines: stockedMeds,
      stocks,
      catalog: [unstockedRef, stockedRefDuplicate],
    });

    const res = await smartPosMedicineSearch(
      { q: "Panadol", branchId, includeSimilar: false },
      staffUser,
    );

    assert.equal(res.catalogSearched, true);
    assert.equal(res.exactInBranch.length, 3);
    assert.equal(res.similarInBranch.length, 0);
    // Reference-only includes Panadol Night, deduplicating already in-stock Panadol Stocked 1
    assert.equal(res.referenceOnly.length, 1);
    assert.equal(res.referenceOnly[0].nameEn, "Panadol Night 500mg");
    assert.equal(res.referenceOnly[0].sellable, false);
    assert.equal(res.referenceOnly[0].inStock, false);
    assert.equal(store.wasMutated(), false);
  });

  it("includes reference-catalog medicines in partial barcode prefix search when includeCatalog=true", async () => {
    const catalogOnlyNormDoc = {
      _id: oid(),
      source: "invoice_purchase",
      sourceId: 9004,
      nameEn: "Cataflam 50mg Tablets",
      nameAr: "كتافلام 50 مجم",
      activeIngredient: "Diclofenac Potassium",
      strength: "50mg",
      dosageForm: "Tablet",
      manufacturer: "Novartis",
      referencePriceMinor: 5200,
      barcode: null,
      normalizedBarcode: "6221112223334",
      barcodes: ["6221112223334"],
      hasDuplicateBarcode: false,
    };

    const store = setupStore({
      ownerId,
      branchId,
      medicines: [],
      stocks: [],
      catalog: [catalogOnlyNormDoc],
    });

    const res = await searchBarcodesByPrefix(
      { q: "622111", branchId, includeCatalog: true, limit: 12 },
      staffUser,
    );

    assert.equal(res.results.length, 1);
    assert.equal(res.results[0].source, "catalog");
    assert.equal(res.results[0].medicineId, null);
    assert.equal(res.results[0].brandName, "Cataflam 50mg Tablets");
    assert.equal(res.results[0].matchedBarcode, "6221112223334");
    assert.equal(store.wasMutated(), false);
  });

  it("multi-branch pharmacy: preserves Current Branch, Other Branch (unavailable in current), and raw-production Reference Catalog categories without duplicates or suppression", async () => {
    const branch2Id = oid();
    const branch3Id = oid();
    const ownerUser = {
      _id: ownerId,
      ownerId,
      role: RoleEnum.OWNER,
      permissions: {},
    };

    // 3 stocked medicines in current branch
    const stockedMeds = [1, 2, 3].map((idx) => ({
      _id: oid(),
      scope: "tenant",
      ownerId,
      status: MedicineStatusEnum.ACTIVE,
      brandName: `Augmentin Stocked ${idx}`,
      brandNameAr: `أوجمنتين متوفر ${idx}`,
      activeIngredient: "Amoxicillin + Clavulanic Acid",
      defaultSellingPriceMinor: 11000,
    }));
    // 1 registered medicine unavailable in current branch, stocked in Branch 2 & Branch 3
    const otherBranchOnlyMed = {
      _id: oid(),
      scope: "tenant",
      ownerId,
      status: MedicineStatusEnum.ACTIVE,
      brandName: "Augmentin 625mg Branch2",
      brandNameAr: "أوجمنتين 625 فرع 2",
      activeIngredient: "Amoxicillin + Clavulanic Acid",
      defaultSellingPriceMinor: 9500,
    };
    // 1 clinically similar medicine ALREADY in stock in current branch AND Branch 2 (must NOT duplicate into availableInOtherBranches!)
    const similarInBothBranchesMed = {
      _id: oid(),
      scope: "tenant",
      ownerId,
      status: MedicineStatusEnum.ACTIVE,
      brandName: "Hibiotic 1g",
      brandNameAr: "هايبيوتك 1 جم",
      activeIngredient: "Amoxicillin + Clavulanic Acid",
      defaultSellingPriceMinor: 8500,
    };

    // Raw production eg_drugs.json document — NO nameEn, NO nameAr, NO normalizedName!
    const rawProdAugmentin = {
      _id: oid(),
      id: 7701,
      name: "Augmentin 1g Suspension",
      arabic: Buffer.from("أوجمنتين 1 جم شراب", "utf8").toString("latin1"),
      active: "Amoxicillin + Clavulanic Acid",
      company: "GSK",
      price: "125",
      units: "1",
      barcode: "6221010777888",
    };
    // Duplicate of otherBranchOnlyMed in reference catalog (must be deduplicated out of referenceOnly!)
    const rawProdRegisteredDup = {
      _id: oid(),
      id: 7702,
      name: "Augmentin 625mg Branch2",
      arabic: "أوجمنتين 625 فرع 2",
      active: "Amoxicillin + Clavulanic Acid",
      company: "GSK",
      price: "95",
      units: "1",
      barcode: "6221010777889",
    };

    const store = setupStore({
      ownerId,
      branchId,
      extraBranches: [
        {
          _id: branch2Id,
          ownerId,
          name: "Maadi Branch",
          status: BranchStatusEnum.ACTIVE,
        },
        {
          _id: branch3Id,
          ownerId,
          name: "Nasr City Branch",
          status: BranchStatusEnum.ACTIVE,
        },
      ],
      medicines: [...stockedMeds, otherBranchOnlyMed, similarInBothBranchesMed],
      stocks: [
        ...stockedMeds.map((m) => ({
          _id: oid(),
          ownerId,
          branchId,
          medicineId: m._id,
          availableQuantity: 5,
          sellingPriceMinor: 11000,
        })),
        // Similar medicine is IN STOCK in both Main Branch and Maadi Branch
        {
          _id: oid(),
          ownerId,
          branchId,
          medicineId: similarInBothBranchesMed._id,
          availableQuantity: 6,
          sellingPriceMinor: 8500,
        },
        {
          _id: oid(),
          ownerId,
          branchId: branch2Id,
          medicineId: similarInBothBranchesMed._id,
          availableQuantity: 9,
          sellingPriceMinor: 8500,
        },
        // Out-of-stock medicine in Main Branch, available in Maadi & Nasr City
        {
          _id: oid(),
          ownerId,
          branchId: branch2Id,
          medicineId: otherBranchOnlyMed._id,
          availableQuantity: 12,
          sellingPriceMinor: 9500,
        },
        {
          _id: oid(),
          ownerId,
          branchId: branch3Id,
          medicineId: otherBranchOnlyMed._id,
          availableQuantity: 4,
          sellingPriceMinor: 9500,
        },
      ],
      catalog: [rawProdAugmentin, rawProdRegisteredDup],
    });

    // 1. Partial English search ("Augm") with includeSimilar=true across multi-branch pharmacy
    const enRes = await smartPosMedicineSearch(
      { q: "Augm", branchId, includeSimilar: true },
      ownerUser,
    );
    assert.equal(enRes.exactInBranch.length, 3);
    assert.equal(enRes.similarInBranch.length, 1);
    assert.equal(enRes.similarInBranch[0].brandName, "Hibiotic 1g");
    assert.equal(enRes.outOfStockInBranch.length, 1);
    // Other branches contains ONLY medicines unavailable in current branch (NOT Hibiotic 1g which is already in current branch!)
    assert.equal(enRes.availableInOtherBranches.length, 2);
    assert.ok(
      enRes.availableInOtherBranches.every(
        (x) => x.medicineId === String(otherBranchOnlyMed._id),
      ),
    );
    // Reference-only contains ONLY unregistered raw production doc (deduplicating rawProdRegisteredDup!)
    assert.equal(enRes.referenceOnly.length, 1);
    assert.equal(enRes.referenceOnly[0].nameEn, "Augmentin 1g Suspension");
    assert.equal(enRes.referenceOnly[0].nameAr, "أوجمنتين 1 جم شراب");
    assert.equal(enRes.referenceOnly[0].referencePriceMinor, 12500);
    assert.equal(enRes.referenceOnly[0].sellable, false);

    // 2. Partial Arabic search WITHOUT hamza ("اوجمن") with includeSimilar=false -> still returns all 3 categories!
    clearReferenceCatalogSearchCache();
    const arRes = await smartPosMedicineSearch(
      { q: "اوجمن", branchId, includeSimilar: false },
      ownerUser,
    );
    assert.equal(arRes.exactInBranch.length, 3);
    assert.equal(arRes.availableInOtherBranches.length, 2);
    assert.equal(arRes.referenceOnly.length, 1);
    assert.equal(arRes.referenceOnly[0].nameEn, "Augmentin 1g Suspension");
    assert.equal(arRes.referenceOnly[0].nameAr, "أوجمنتين 1 جم شراب");

    // 3. Barcode search against raw production reference doc -> appears in referenceOnly
    clearReferenceCatalogSearchCache();
    const bcRes = await smartPosMedicineSearch(
      { q: "6221010777888", branchId, includeSimilar: false },
      ownerUser,
    );
    assert.equal(bcRes.referenceOnly.length, 1);
    assert.equal(bcRes.referenceOnly[0].barcode, "6221010777888");

    // 4. Staff with canSearchCrossBranch: false never sees other branches, still sees reference catalog!
    clearReferenceCatalogSearchCache();
    const restrictedStaffRes = await smartPosMedicineSearch(
      { q: "Augm", branchId, includeSimilar: false },
      staffUser,
    );
    assert.equal(restrictedStaffRes.availableInOtherBranches.length, 0);
    assert.equal(restrictedStaffRes.referenceOnly.length, 1);
    assert.equal(restrictedStaffRes.referenceOnly[0].nameEn, "Augmentin 1g Suspension");

    assert.equal(store.wasMutated(), false);
  });
});
