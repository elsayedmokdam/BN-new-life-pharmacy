import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import {
  MedicineModel,
  PharmacyStockModel,
  StockBatchModel,
} from "../src/DB/models/index.js";
import {
  authed,
  createSuperAdmin,
  loginAs,
  PASSWORD,
  setupDb,
  teardownDb,
} from "./_helpers.js";

let SA;
let OWNER_A;
let OWNER_B;
let STAFF_A;
let branchA1;
let branchA2;
let supplierA;
let medPanadol;
let medTenantA;
let stripBarcodeId;

before(async () => {
  await setupDb();
  await createSuperAdmin();
  SA = authed(await loginAs("superadmin@newlife.test"));

  const plan = await SA.post("/subscriptions/plans").send({
    name: "Pro",
    code: "PRO-BC",
    priceMinor: 300000,
    durationDays: 30,
    maxBranches: 3,
    maxStaff: 5,
    monthlyOcrQuota: 20,
    monthlyWhatsappQuota: 20,
  });
  const planId = plan.body.data._id;

  await SA.post("/owners").send({
    fullName: "Owner A",
    email: "bc.owner.a@newlife.test",
    phone: "+201001112233",
    password: PASSWORD,
    confirmPassword: PASSWORD,
    businessName: "Pharmacy A",
    planId,
    cashCollectedMinor: 300000,
    paymentMethod: "cash",
  });
  await SA.post("/owners").send({
    fullName: "Owner B",
    email: "bc.owner.b@newlife.test",
    phone: "+201004445566",
    password: PASSWORD,
    confirmPassword: PASSWORD,
    businessName: "Pharmacy B",
    planId,
    cashCollectedMinor: 300000,
    paymentMethod: "cash",
  });

  OWNER_A = authed(await loginAs("bc.owner.a@newlife.test"));
  OWNER_B = authed(await loginAs("bc.owner.b@newlife.test"));

  branchA1 = (
    await OWNER_A.post("/branches").send({
      name: "Branch A1",
      address: "10 Nile St",
      phone: "+20223580001",
    })
  ).body.data;

  branchA2 = (
    await OWNER_A.post("/branches").send({
      name: "Branch A2",
      address: "20 Nile St",
      phone: "+20223580002",
    })
  ).body.data;

  await OWNER_A.post("/staff").send({
    fullName: "Staff A1 Only",
    email: "bc.staff.a1@newlife.test",
    phone: "+201007778899",
    password: PASSWORD,
    confirmPassword: PASSWORD,
    branchIds: [branchA1._id],
  });
  STAFF_A = authed(await loginAs("bc.staff.a1@newlife.test"));

  supplierA = (
    await OWNER_A.post("/suppliers").send({
      name: "PharmaDist",
      phone: "+201009998877",
    })
  ).body.data;

  // Global medicine by Super Admin
  medPanadol = (
    await SA.post("/medicines").send({
      brandName: "Panadol Extra",
      genericName: "Paracetamol",
      barcode: "4006381333931",
      unitOfMeasurement: "strip",
      defaultPurchasePriceMinor: 1000,
      defaultSellingPriceMinor: 1500,
    })
  ).body.data;

  // Private tenant medicine by Owner A
  medTenantA = (
    await OWNER_A.post("/medicines").send({
      brandName: "Tenant A Special",
      barcode: "6221112223334",
      unitOfMeasurement: "strip",
      defaultPurchasePriceMinor: 2000,
      defaultSellingPriceMinor: 3000,
    })
  ).body.data;
});

after(teardownDb);

test("1. POST /barcodes/parse parses GS1 DataMatrix & validates checksums", async () => {
  const res = await OWNER_A.post("/barcodes/parse").send({
    barcode: "(01)04006381333931(17)281231(10)LOT-A1(21)SER-9",
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.barcode, "4006381333931");
  assert.equal(res.body.data.batchNumber, "LOT-A1");
  assert.equal(res.body.data.expiryDate, "2028-12-31");
  assert.equal(res.body.data.serialNumber, "SER-9");
  assert.equal(res.body.data.isValidChecksum, true);
});

test("2. Barcode registration, metadata, duplicate protection, update, soft deactivation & unauthorized check", async () => {
  // Unauthorized staff cannot register barcode
  const staffAttempt = await STAFF_A.post(`/medicines/${medTenantA._id}/barcodes`).send({
    barcode: "6229998887776",
  });
  assert.equal(staffAttempt.status, 403);

  // Register a box barcode with conversionFactor = 10 strips
  const addBox = await OWNER_A.post(`/medicines/${medPanadol._id}/barcodes`).send({
    barcode: "6221010101018",
    barcodeType: "box",
    packageUnit: "box",
    conversionFactor: 10,
    source: "scanner",
  });
  assert.equal(addBox.status, 201, JSON.stringify(addBox.body));
  const boxRec = addBox.body.data.barcodes.find((b) => b.barcode === "6221010101018");
  assert.ok(boxRec);
  assert.equal(boxRec.packageUnit, "box");
  assert.equal(boxRec.conversionFactor, 10);
  stripBarcodeId = boxRec._id;

  // Duplicate barcode on same or another medicine rejected with 409
  const dupSame = await OWNER_A.post(`/medicines/${medPanadol._id}/barcodes`).send({
    barcode: "6221010101018",
  });
  assert.equal(dupSame.status, 409);

  const dupOther = await OWNER_A.post(`/medicines/${medTenantA._id}/barcodes`).send({
    barcode: "6221010101018",
  });
  assert.equal(dupOther.status, 409);

  // Update metadata
  const patchRes = await OWNER_A.patch(
    `/medicines/${medPanadol._id}/barcodes/${stripBarcodeId}`,
  ).send({ conversionFactor: 5, packageUnit: "half-box" });
  assert.equal(patchRes.status, 200);
  const updatedRec = patchRes.body.data.barcodes.find((b) => b._id === stripBarcodeId);
  assert.equal(updatedRec.conversionFactor, 5);
  assert.equal(updatedRec.packageUnit, "half-box");

  // Restore to 10 for POS tests below
  await OWNER_A.patch(`/medicines/${medPanadol._id}/barcodes/${stripBarcodeId}`).send({
    conversionFactor: 10,
    packageUnit: "box",
  });

  // Register temporary barcode -> deactivate -> reassign cleanly
  const tmpRes = await OWNER_A.post(`/medicines/${medTenantA._id}/barcodes`).send({
    barcode: "6220000111122",
  });
  assert.equal(tmpRes.status, 201);
  const tmpId = tmpRes.body.data.barcodes.find((b) => b.barcode === "6220000111122")._id;

  const delRes = await OWNER_A.delete(`/medicines/${medTenantA._id}/barcodes/${tmpId}`);
  assert.equal(delRes.status, 200);
  assert.ok(!delRes.body.data.alternativeBarcodes.includes("6220000111122"));

  // Reassigning soft-deactivated barcode succeeds
  const reassign = await OWNER_A.post(`/medicines/${medPanadol._id}/barcodes`).send({
    barcode: "6220000111122",
  });
  assert.equal(reassign.status, 201);
});

test("3. Unknown barcode returns exists:false without auto-creating medicine; strict tenant & branch isolation", async () => {
  const countBefore = await MedicineModel.countDocuments();
  const unknown = await OWNER_A.get("/medicines/barcode/9998887776665");
  assert.equal(unknown.status, 200);
  assert.equal(unknown.body.data.exists, false);
  assert.equal(unknown.body.data.medicine, null);
  assert.equal(await MedicineModel.countDocuments(), countBefore);

  // Tenant isolation: Owner B cannot access Owner A's private medicine or tenant barcode
  const crossTenant1 = await OWNER_B.get("/medicines/barcode/6221112223334");
  assert.equal(crossTenant1.status, 200);
  assert.equal(crossTenant1.body.data.exists, false);

  const crossTenant2 = await OWNER_B.post("/medicines/scan-barcode").send({
    barcode: "6221010101018",
  });
  assert.equal(crossTenant2.status, 200);
  assert.equal(crossTenant2.body.data.exists, false);

  // Branch isolation: Staff A1 cannot query Branch A2 via POS scan or barcode lookup
  const crossBranchLookup = await STAFF_A.get(
    `/medicines/barcode/4006381333931?branchId=${branchA2._id}`,
  );
  assert.equal(crossBranchLookup.status, 403);

  const crossBranchPos = await STAFF_A.post("/pos/scan").send({
    barcode: "4006381333931",
    branchId: branchA2._id,
  });
  assert.equal(crossBranchPos.status, 403);
});

test("4. POS scan enforces FEFO, excludes expired batches, applies package conversion, and never mutates stock", async () => {
  // Purchase 2 active batches for Panadol (6 strips expiring soon + 8 strips expiring later)
  const pur1 = await OWNER_A.post("/purchases").send({
    branchId: branchA1._id,
    supplierId: supplierA._id,
    invoiceDate: "2026-10-01",
    items: [
      {
        medicineId: medPanadol._id,
        quantity: 6,
        unitPurchasePriceMinor: 1000,
        sellingPriceMinor: 1500,
        batchNumber: "FEFO-EARLY",
        expiryDate: "2027-03-01",
      },
      {
        medicineId: medPanadol._id,
        quantity: 8,
        unitPurchasePriceMinor: 1000,
        sellingPriceMinor: 1500,
        batchNumber: "FEFO-LATER",
        expiryDate: "2028-06-01",
      },
    ],
  });
  assert.equal(pur1.status, 201, JSON.stringify(pur1.body));
  const app1 = await OWNER_A.post(`/purchases/${pur1.body.data._id}/approve`).send({});
  assert.equal(app1.status, 200);

  // Also seed an EXPIRED batch on medTenantA to test expired-only rejection
  const purExp = await OWNER_A.post("/purchases").send({
    branchId: branchA1._id,
    supplierId: supplierA._id,
    invoiceDate: "2026-10-01",
    items: [
      {
        medicineId: medTenantA._id,
        quantity: 5,
        unitPurchasePriceMinor: 2000,
        sellingPriceMinor: 3000,
        batchNumber: "EXP-OLD",
        expiryDate: "2020-01-01",
      },
    ],
  });
  await OWNER_A.post(`/purchases/${purExp.body.data._id}/approve`).send({});

  // Scan expired-only medicine at POS -> blocked
  const expScan = await STAFF_A.post("/pos/scan").send({
    barcode: "6221112223334",
    branchId: branchA1._id,
  });
  assert.equal(expScan.status, 200);
  assert.equal(expScan.body.data.posReady, false);
  assert.equal(expScan.body.data.reason, "expired_only");
  assert.equal(expScan.body.data.availableQuantity, 0);
  assert.equal(expScan.body.data.expiredStockQuantity, 5);
  // BR-06: staff NEVER sees defaultPurchasePriceMinor
  assert.equal(expScan.body.data.medicine.defaultPurchasePriceMinor, undefined);

  // Scan box barcode (conversionFactor=10) on Panadol (14 strips available across 2 batches)
  const boxScan = await STAFF_A.post("/sales/pos/scan").send({
    barcode: "6221010101018",
    branchId: branchA1._id,
    requestedPackages: 1,
  });
  assert.equal(boxScan.status, 200, JSON.stringify(boxScan.body));
  assert.equal(boxScan.body.data.posReady, true);
  assert.equal(boxScan.body.data.packageUnit, "box");
  assert.equal(boxScan.body.data.conversionFactor, 10);
  assert.equal(boxScan.body.data.requestedBaseUnits, 10);
  assert.equal(boxScan.body.data.packageSellingPriceMinor, 15000);
  assert.equal(boxScan.body.data.availableQuantity, 14);
  // FEFO preview spans FEFO-EARLY (6) + FEFO-LATER (4)
  assert.equal(boxScan.body.data.fefoPreview.length, 2);
  assert.equal(boxScan.body.data.fefoPreview[0].batchNumber, "FEFO-EARLY");
  assert.equal(boxScan.body.data.fefoPreview[0].quantity, 6);
  assert.equal(boxScan.body.data.fefoPreview[1].batchNumber, "FEFO-LATER");
  assert.equal(boxScan.body.data.fefoPreview[1].quantity, 4);

  // Requesting 2 boxes (20 base units > 14) -> insufficient_stock
  const overScan = await STAFF_A.post("/pos/scan").send({
    barcode: "6221010101018",
    branchId: branchA1._id,
    requestedPackages: 2,
  });
  assert.equal(overScan.status, 200);
  assert.equal(overScan.body.data.posReady, false);
  assert.equal(overScan.body.data.reason, "insufficient_stock");

  // Confirm scanning NEVER mutated stock
  const stockCheck = await PharmacyStockModel.findOne({
    branchId: branchA1._id,
    medicineId: medPanadol._id,
  }).lean();
  assert.equal(stockCheck.availableQuantity, 14);

  // Open shift and complete real cash sale using existing POST /sales with 10 base units
  await STAFF_A.post("/shifts/open").send({
    branchId: branchA1._id,
    openingCashMinor: 50000,
  });
  const saleRes = await STAFF_A.post("/sales").send({
    branchId: branchA1._id,
    paymentMethod: "cash",
    cashReceivedMinor: 20000,
    items: [
      {
        medicineId: medPanadol._id,
        quantity: 10,
        scannedBarcode: "6221010101018",
        packageUnit: "box",
        conversionFactor: 10,
      },
    ],
  });
  assert.equal(saleRes.status, 201, JSON.stringify(saleRes.body));
  assert.equal(saleRes.body.data.items[0].packageUnit, "box");
  assert.equal(saleRes.body.data.items[0].conversionFactor, 10);
  assert.equal(saleRes.body.data.items[0].batchAllocations.length, 2);
  assert.equal(saleRes.body.data.items[0].batchAllocations[0].batchNumber, "FEFO-EARLY");
  assert.equal(saleRes.body.data.items[0].batchAllocations[0].quantity, 6);
  assert.equal(saleRes.body.data.items[0].batchAllocations[1].batchNumber, "FEFO-LATER");
  assert.equal(saleRes.body.data.items[0].batchAllocations[1].quantity, 4);

  // Verify remaining stock is exactly 4 strips on FEFO-LATER
  const batchesAfter = await StockBatchModel.find({
    branchId: branchA1._id,
    medicineId: medPanadol._id,
  })
    .sort({ expiryDate: 1 })
    .lean();
  assert.equal(batchesAfter[0].remainingQuantity, 0);
  assert.equal(batchesAfter[1].remainingQuantity, 4);
});
