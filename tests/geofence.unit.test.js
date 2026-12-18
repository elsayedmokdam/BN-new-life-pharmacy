import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
  ActivityActionEnum,
  BranchStatusEnum,
  RoleEnum,
} from "../src/common/enum/index.js";
import {
  GEOFENCE_ERROR_CODES,
  calculateHaversineDistanceMeters,
  evaluateBranchAccuracyAndDistance,
  evaluateBranchGeofence,
  extractLocationFromRequest,
  sanitizeBranchForRole,
  validateReportedLocation,
  verifyUserGeofenceAccess,
} from "../src/modules/geofence/geofence.service.js";
import { geofenceMiddleware } from "../src/middleware/geofence.middleware.js";
import {
  getBranchGeofence,
  updateBranchGeofence,
} from "../src/modules/branch/branch.service.js";
import {
  ActivityLogModel,
  PharmacyModel,
  StaffPharmacyModel,
} from "../src/DB/models/index.js";

const OWNER_ID = new mongoose.Types.ObjectId().toString();
const OTHER_OWNER_ID = new mongoose.Types.ObjectId().toString();
const STAFF_ID = new mongoose.Types.ObjectId().toString();
const BRANCH_A_ID = new mongoose.Types.ObjectId().toString();
const BRANCH_B_ID = new mongoose.Types.ObjectId().toString();

// Cairo reference point
const BRANCH_A_LAT = 30.0444;
const BRANCH_A_LNG = 31.2357;

// Helper: offset latitude by approximate meters north
const offsetLatMeters = (lat, meters) => lat + meters / 111_320;

const makeBranch = (overrides = {}) => ({
  _id: BRANCH_A_ID,
  ownerId: OWNER_ID,
  name: "Downtown Branch",
  status: BranchStatusEnum.ACTIVE,
  geofenceEnabled: true,
  allowedRadius: 100,
  location: { latitude: BRANCH_A_LAT, longitude: BRANCH_A_LNG },
  ...overrides,
});

const makeStaffUser = (overrides = {}) => ({
  _id: STAFF_ID,
  role: RoleEnum.STAFF,
  ownerId: OWNER_ID,
  assignedBranchIds: [BRANCH_A_ID],
  ...overrides,
});

test("Haversine distance returns 0 for identical coordinates and accurate small/large distances", () => {
  assert.equal(
    calculateHaversineDistanceMeters(
      BRANCH_A_LAT,
      BRANCH_A_LNG,
      BRANCH_A_LAT,
      BRANCH_A_LNG,
    ),
    0,
  );

  // ~50m north
  const d50 = calculateHaversineDistanceMeters(
    BRANCH_A_LAT,
    BRANCH_A_LNG,
    offsetLatMeters(BRANCH_A_LAT, 50),
    BRANCH_A_LNG,
  );
  assert.ok(d50 > 45 && d50 < 55, `Expected ~50m, got ${d50}`);

  // Cairo to Alexandria (~178 km)
  const cairoToAlex = calculateHaversineDistanceMeters(
    30.0444,
    31.2357,
    31.2001,
    29.9187,
  );
  assert.ok(
    cairoToAlex > 170_000 && cairoToAlex < 190_000,
    `Expected ~178km, got ${cairoToAlex}`,
  );
});

test("Staff inside allowed branch radius is ALLOWED", () => {
  const now = Date.now();
  const res = evaluateBranchGeofence({
    user: makeStaffUser(),
    branches: [makeBranch({ allowedRadius: 100 })],
    reportedLocation: {
      latitude: offsetLatMeters(BRANCH_A_LAT, 30),
      longitude: BRANCH_A_LNG,
      accuracy: 15,
      timestamp: now - 5_000,
    },
    nowMs: now,
  });

  assert.equal(res.allowed, true);
  assert.equal(res.code, "GEOFENCE_VERIFIED");
  assert.equal(res.matchedBranchId, BRANCH_A_ID);
  assert.ok(res.distanceMeters <= 100);
});

test("Staff outside allowed branch radius is BLOCKED with GEOFENCE_OUT_OF_RANGE", () => {
  const now = Date.now();
  const res = evaluateBranchGeofence({
    user: makeStaffUser(),
    branches: [makeBranch({ allowedRadius: 100 })],
    reportedLocation: {
      latitude: offsetLatMeters(BRANCH_A_LAT, 350),
      longitude: BRANCH_A_LNG,
      accuracy: 15,
      timestamp: now - 5_000,
    },
    nowMs: now,
  });

  assert.equal(res.allowed, false);
  assert.equal(res.code, GEOFENCE_ERROR_CODES.OUT_OF_RANGE);
  assert.ok(res.distanceMeters > 100);
});

test("Exact boundary condition: distance === allowedRadius is ALLOWED, > allowedRadius is BLOCKED", () => {
  const now = Date.now();
  const testLat = offsetLatMeters(BRANCH_A_LAT, 100);
  const exactDistance = calculateHaversineDistanceMeters(
    BRANCH_A_LAT,
    BRANCH_A_LNG,
    testLat,
    BRANCH_A_LNG,
  );

  // Exact match: allowedRadius === exactDistance -> allowed (inclusive <=)
  const atBoundary = evaluateBranchGeofence({
    user: makeStaffUser(),
    branches: [makeBranch({ allowedRadius: exactDistance })],
    reportedLocation: {
      latitude: testLat,
      longitude: BRANCH_A_LNG,
      accuracy: 10,
      timestamp: now,
    },
    nowMs: now,
  });
  assert.equal(atBoundary.allowed, true);

  // 1 meter tighter than actual distance -> blocked
  const outsideBoundary = evaluateBranchGeofence({
    user: makeStaffUser(),
    branches: [makeBranch({ allowedRadius: exactDistance - 1 })],
    reportedLocation: {
      latitude: testLat,
      longitude: BRANCH_A_LNG,
      accuracy: 10,
      timestamp: now,
    },
    nowMs: now,
  });
  assert.equal(outsideBoundary.allowed, false);
  assert.equal(outsideBoundary.code, GEOFENCE_ERROR_CODES.OUT_OF_RANGE);
});

test("Missing, invalid, stale, and low-accuracy locations are rejected for Staff", () => {
  const now = Date.now();
  const branch = makeBranch();

  // Missing location
  const missing = evaluateBranchGeofence({
    user: makeStaffUser(),
    branches: [branch],
    reportedLocation: null,
    nowMs: now,
  });
  assert.equal(missing.allowed, false);
  assert.equal(missing.code, GEOFENCE_ERROR_CODES.LOCATION_REQUIRED);

  // Invalid coordinates (latitude 95 out of [-90..90])
  const invalid = evaluateBranchGeofence({
    user: makeStaffUser(),
    branches: [branch],
    reportedLocation: {
      latitude: 95,
      longitude: 31.2,
      accuracy: 10,
      timestamp: now,
    },
    nowMs: now,
  });
  assert.equal(invalid.allowed, false);
  assert.equal(invalid.code, GEOFENCE_ERROR_CODES.LOCATION_INVALID);

  // Stale timestamp (10 minutes old when max is 300s)
  const stale = evaluateBranchGeofence({
    user: makeStaffUser(),
    branches: [branch],
    reportedLocation: {
      latitude: BRANCH_A_LAT,
      longitude: BRANCH_A_LNG,
      accuracy: 10,
      timestamp: now - 600_000,
    },
    nowMs: now,
    maxAgeSeconds: 300,
  });
  assert.equal(stale.allowed, false);
  assert.equal(stale.code, GEOFENCE_ERROR_CODES.LOCATION_STALE);

  // Future skewed timestamp
  const futureSkew = validateReportedLocation(
    {
      latitude: BRANCH_A_LAT,
      longitude: BRANCH_A_LNG,
      accuracy: 10,
      timestamp: now + 180_000,
    },
    { nowMs: now, futureSkewSeconds: 60 },
  );
  assert.equal(futureSkew.valid, false);
  assert.equal(futureSkew.code, GEOFENCE_ERROR_CODES.LOCATION_STALE);

  // Low accuracy (500m > max 200m)
  const lowAcc = evaluateBranchGeofence({
    user: makeStaffUser(),
    branches: [branch],
    reportedLocation: {
      latitude: BRANCH_A_LAT,
      longitude: BRANCH_A_LNG,
      accuracy: 500,
      timestamp: now,
    },
    nowMs: now,
    maxAccuracyMeters: 200,
  });
  assert.equal(lowAcc.allowed, false);
  assert.equal(lowAcc.code, GEOFENCE_ERROR_CODES.LOW_ACCURACY);
});

test("Pharmacy Owner is ALWAYS geographically exempt even outside all branches with no location", () => {
  const res = evaluateBranchGeofence({
    user: {
      _id: OWNER_ID,
      role: RoleEnum.OWNER,
      ownerId: OWNER_ID,
      assignedBranchIds: [],
    },
    branches: [makeBranch({ geofenceEnabled: true })],
    reportedLocation: null,
  });

  assert.equal(res.allowed, true);
  assert.equal(res.exempt, true);
  assert.equal(res.code, "GEOFENCE_OWNER_EXEMPT");
});

test("Super Admin has explicit platform-level exemption and never inherits Owner branch permissions", () => {
  const res = evaluateBranchGeofence({
    user: {
      _id: new mongoose.Types.ObjectId().toString(),
      role: RoleEnum.SUPER_ADMIN,
    },
    branches: [makeBranch({ geofenceEnabled: true })],
    reportedLocation: null,
  });

  assert.equal(res.allowed, true);
  assert.equal(res.exempt, true);
  assert.equal(res.code, "GEOFENCE_SUPER_ADMIN_EXEMPT");
});

test("Disabled Geofencing allows Staff from any location without requiring coordinates", () => {
  const res = evaluateBranchGeofence({
    user: makeStaffUser(),
    branches: [makeBranch({ geofenceEnabled: false })],
    reportedLocation: null,
  });

  assert.equal(res.allowed, true);
  assert.equal(res.geofenceActive, false);
  assert.equal(res.code, "GEOFENCE_DISABLED");
});

test("Misconfigured branch (geofenceEnabled: true without coordinates) fails closed for Staff", () => {
  const res = evaluateBranchGeofence({
    user: makeStaffUser(),
    branches: [makeBranch({ geofenceEnabled: true, location: { latitude: null, longitude: null } })],
    reportedLocation: {
      latitude: BRANCH_A_LAT,
      longitude: BRANCH_A_LNG,
      accuracy: 10,
      timestamp: Date.now(),
    },
  });

  assert.equal(res.allowed, false);
  assert.equal(res.code, GEOFENCE_ERROR_CODES.NOT_CONFIGURED);
});

test("Staff assigned to Branch A cannot bypass geofence by being inside unassigned Branch B or targeting Branch B", () => {
  const now = Date.now();
  const branchA = makeBranch({
    _id: BRANCH_A_ID,
    location: { latitude: 30.0444, longitude: 31.2357 },
    allowedRadius: 100,
  });
  const branchB = makeBranch({
    _id: BRANCH_B_ID,
    location: { latitude: 31.2001, longitude: 29.9187 }, // Alexandria
    allowedRadius: 100,
  });

  // Staff assigned ONLY to Branch A stands inside Branch B and sends targetBranchId = BRANCH_B_ID
  const res = evaluateBranchGeofence({
    user: makeStaffUser({ assignedBranchIds: [BRANCH_A_ID] }),
    branches: [branchA, branchB],
    targetBranchId: BRANCH_B_ID,
    reportedLocation: {
      latitude: 31.2001,
      longitude: 29.9187,
      accuracy: 10,
      timestamp: now,
    },
    nowMs: now,
  });

  assert.equal(res.allowed, false);
  assert.equal(res.code, GEOFENCE_ERROR_CODES.OUT_OF_RANGE);
  assert.equal(res.checkedBranchId, BRANCH_A_ID);
});

test("sanitizeBranchForRole strips exact branch coordinates for Staff and preserves them for Owner", () => {
  const branch = makeBranch();

  const forStaff = sanitizeBranchForRole(branch, RoleEnum.STAFF);
  assert.equal("location" in forStaff, false);
  assert.equal(forStaff.geofenceEnabled, true);
  assert.equal(forStaff.allowedRadius, 100);

  const forOwner = sanitizeBranchForRole(branch, RoleEnum.OWNER);
  assert.deepEqual(forOwner.location, {
    latitude: BRANCH_A_LAT,
    longitude: BRANCH_A_LNG,
  });
});

test("extractLocationFromRequest reads both body.location and X-User-* headers", () => {
  const fromHeaders = extractLocationFromRequest({
    headers: {
      "x-user-latitude": "30.0444",
      "x-user-longitude": "31.2357",
      "x-user-location-accuracy": "12",
      "x-user-location-timestamp": "1700000000000",
    },
  });
  assert.deepEqual(fromHeaders, {
    latitude: 30.0444,
    longitude: 31.2357,
    accuracy: 12,
    timestamp: 1700000000000,
  });

  const fromBody = extractLocationFromRequest({
    body: {
      location: {
        latitude: 30.05,
        longitude: 31.24,
        accuracy: 8,
        timestamp: 1700000005000,
      },
    },
  });
  assert.equal(fromBody.latitude, 30.05);
  assert.equal(fromBody.longitude, 31.24);
});

test("Direct API middleware blocks Staff outside radius even if request body tries to spoof role='owner', and audit log omits raw coordinates", async () => {
  const origStaffFind = StaffPharmacyModel.find;
  const origPharmacyFind = PharmacyModel.find;
  const origActivityCreate = ActivityLogModel.create;

  const loggedActivities = [];
  StaffPharmacyModel.find = () => ({
    select: () => ({
      lean: async () => [{ branchId: BRANCH_A_ID }],
    }),
  });
  PharmacyModel.find = () => ({
    select: () => ({
      lean: async () => [makeBranch({ allowedRadius: 100 })],
    }),
  });
  ActivityLogModel.create = async (doc) => {
    const entry = Array.isArray(doc) ? doc[0] : doc;
    loggedActivities.push(entry);
    return doc;
  };

  try {
    const mw = geofenceMiddleware({ context: "api" });

    // Staff outside branch attempting to spoof role='owner' in body
    const req = {
      user: makeStaffUser(),
      body: { role: RoleEnum.OWNER, assignedBranchIds: [BRANCH_B_ID] },
      headers: {
        "x-user-latitude": String(offsetLatMeters(BRANCH_A_LAT, 500)),
        "x-user-longitude": String(BRANCH_A_LNG),
        "x-user-location-accuracy": "15",
        "x-user-location-timestamp": String(Date.now()),
      },
      ip: "127.0.0.1",
      get: () => "test-agent",
    };

    await assert.rejects(
      () => mw(req, {}, () => {}),
      (err) =>
        err?.cause?.status === 403 &&
        err?.cause?.code === GEOFENCE_ERROR_CODES.OUT_OF_RANGE,
    );

    // Give fire-and-forget audit log microtask a tick to flush
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(loggedActivities.length >= 1, "Expected geofence denial audit entry");
    const lastLog = loggedActivities[loggedActivities.length - 1];
    assert.equal(lastLog.action, ActivityActionEnum.GEOFENCE_ACCESS_DENIED);
    // Privacy check: raw coordinates MUST NOT be persisted in audit metadata
    assert.equal("latitude" in (lastLog.newValues ?? {}), false);
    assert.equal("longitude" in (lastLog.newValues ?? {}), false);

    // Owner on the same middleware with NO headers -> passes immediately
    let ownerNextCalled = false;
    await mw(
      {
        user: { _id: OWNER_ID, role: RoleEnum.OWNER, ownerId: OWNER_ID },
        headers: {},
      },
      {},
      (err) => {
        assert.equal(err, undefined);
        ownerNextCalled = true;
      },
    );
    assert.equal(ownerNextCalled, true);
  } finally {
    StaffPharmacyModel.find = origStaffFind;
    PharmacyModel.find = origPharmacyFind;
    ActivityLogModel.create = origActivityCreate;
  }
});

test("Owner can configure own branch geofencing; Staff is blocked with 403 and cross-tenant Owner gets 404", async () => {
  const origFindOne = PharmacyModel.findOne;
  const origActivityCreate = ActivityLogModel.create;

  const logged = [];
  ActivityLogModel.create = async (doc) => {
    const entry = Array.isArray(doc) ? doc[0] : doc;
    logged.push(entry);
    return doc;
  };

  let savedDoc = null;
  const fakeBranchDoc = {
    _id: BRANCH_A_ID,
    ownerId: OWNER_ID,
    name: "Main Branch",
    location: { latitude: null, longitude: null },
    allowedRadius: 100,
    geofenceEnabled: false,
    async save() {
      savedDoc = {
        location: this.location,
        allowedRadius: this.allowedRadius,
        geofenceEnabled: this.geofenceEnabled,
      };
      return this;
    },
    toObject() {
      return {
        _id: this._id,
        ownerId: this.ownerId,
        name: this.name,
        location: this.location,
        allowedRadius: this.allowedRadius,
        geofenceEnabled: this.geofenceEnabled,
      };
    },
  };

  PharmacyModel.findOne = (filter) => {
    const matches =
      String(filter._id) === BRANCH_A_ID &&
      String(filter.ownerId) === OWNER_ID;
    return {
      select: () => ({
        lean: async () => (matches ? fakeBranchDoc.toObject() : null),
      }),
      then: (resolve, reject) =>
        Promise.resolve(matches ? fakeBranchDoc : null).then(resolve, reject),
    };
  };

  try {
    // 1. Staff blocked from reading geofence config
    await assert.rejects(
      () => getBranchGeofence(BRANCH_A_ID, makeStaffUser(), "127.0.0.1"),
      (err) => err?.cause?.status === 403,
    );

    // 2. Staff blocked from updating geofence config (and unauthorized attempt audited)
    await assert.rejects(
      () =>
        updateBranchGeofence(
          BRANCH_A_ID,
          { geofenceEnabled: false },
          makeStaffUser(),
          "127.0.0.1",
        ),
      (err) => err?.cause?.status === 403,
    );
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(
      logged.some(
        (entry) =>
          entry.action === ActivityActionEnum.GEOFENCE_CONFIG_UNAUTHORIZED,
      ),
      "Expected GEOFENCE_CONFIG_UNAUTHORIZED audit log",
    );

    // 3. Another tenant's Owner cannot update this Owner's branch
    await assert.rejects(
      () =>
        updateBranchGeofence(
          BRANCH_A_ID,
          {
            geofenceEnabled: true,
            allowedRadius: 150,
            location: { latitude: BRANCH_A_LAT, longitude: BRANCH_A_LNG },
          },
          { _id: OTHER_OWNER_ID, role: RoleEnum.OWNER, ownerId: OTHER_OWNER_ID },
          "127.0.0.1",
        ),
      (err) => err?.cause?.status === 404,
    );

    // 4. Owner enabling geofencing without coordinates is rejected (400)
    await assert.rejects(
      () =>
        updateBranchGeofence(
          BRANCH_A_ID,
          { geofenceEnabled: true, allowedRadius: 150 },
          { _id: OWNER_ID, role: RoleEnum.OWNER, ownerId: OWNER_ID },
          "127.0.0.1",
        ),
      (err) => err?.cause?.status === 400,
    );

    // 5. Owner configuring valid location & radius succeeds
    const updated = await updateBranchGeofence(
      BRANCH_A_ID,
      {
        geofenceEnabled: true,
        allowedRadius: 250,
        location: { latitude: BRANCH_A_LAT, longitude: BRANCH_A_LNG },
      },
      { _id: OWNER_ID, role: RoleEnum.OWNER, ownerId: OWNER_ID },
      "127.0.0.1",
    );
    assert.equal(updated.geofenceEnabled, true);
    assert.equal(updated.allowedRadius, 250);
    assert.deepEqual(savedDoc.location, {
      latitude: BRANCH_A_LAT,
      longitude: BRANCH_A_LNG,
    });
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(
      logged.some(
        (entry) => entry.action === ActivityActionEnum.GEOFENCE_CONFIG_UPDATED,
      ),
      "Expected GEOFENCE_CONFIG_UPDATED audit log",
    );
  } finally {
    PharmacyModel.findOne = origFindOne;
    ActivityLogModel.create = origActivityCreate;
  }
});

test("verifyUserGeofenceAccess throws 403 on login context when Staff is outside branch", async () => {
  const origStaffFind = StaffPharmacyModel.find;
  const origPharmacyFind = PharmacyModel.find;
  const origActivityCreate = ActivityLogModel.create;

  StaffPharmacyModel.find = () => ({
    select: () => ({
      lean: async () => [{ branchId: BRANCH_A_ID }],
    }),
  });
  PharmacyModel.find = () => ({
    select: () => ({
      lean: async () => [makeBranch({ allowedRadius: 100 })],
    }),
  });
  ActivityLogModel.create = async (doc) => doc;

  try {
    await assert.rejects(
      () =>
        verifyUserGeofenceAccess({
          user: makeStaffUser(),
          reportedLocation: {
            latitude: offsetLatMeters(BRANCH_A_LAT, 400),
            longitude: BRANCH_A_LNG,
            accuracy: 20,
            timestamp: Date.now(),
          },
          context: "login",
        }),
      (err) =>
        err?.cause?.status === 403 &&
        err?.cause?.code === GEOFENCE_ERROR_CODES.OUT_OF_RANGE,
    );
  } finally {
    StaffPharmacyModel.find = origStaffFind;
    PharmacyModel.find = origPharmacyFind;
    ActivityLogModel.create = origActivityCreate;
  }
});

test("Uncertainty-aware accuracy validation handles enclosed indoor fixes, rejects uncertain boundary overlap, and rejects coarse ISP/IP fixes", () => {
  const now = Date.now();

  // 1. Enclosed indoor fix (D=30m, A=250m, R=400m -> D+A=280 <= 400): safely ALLOWED even though A > 200m
  const enclosedIndoor = evaluateBranchGeofence({
    user: makeStaffUser(),
    branches: [makeBranch({ allowedRadius: 400 })],
    reportedLocation: {
      latitude: offsetLatMeters(BRANCH_A_LAT, 30),
      longitude: BRANCH_A_LNG,
      accuracy: 250,
      timestamp: now,
    },
    nowMs: now,
  });
  assert.equal(enclosedIndoor.allowed, true);
  assert.equal(enclosedIndoor.code, "GEOFENCE_VERIFIED");
  assert.equal(enclosedIndoor.measuredAccuracyMeters, 250);

  // 2. Low accuracy inside tight branch (D=10m, A=500m, R=100m): uncertainty overlaps far outside -> DENIED LOW_ACCURACY
  const coarseInsideTight = evaluateBranchGeofence({
    user: makeStaffUser(),
    branches: [makeBranch({ allowedRadius: 100 })],
    reportedLocation: {
      latitude: offsetLatMeters(BRANCH_A_LAT, 10),
      longitude: BRANCH_A_LNG,
      accuracy: 500,
      timestamp: now,
    },
    nowMs: now,
  });
  assert.equal(coarseInsideTight.allowed, false);
  assert.equal(coarseInsideTight.code, GEOFENCE_ERROR_CODES.LOW_ACCURACY);
  assert.equal(coarseInsideTight.measuredAccuracyMeters, 500);
  assert.equal(coarseInsideTight.requiredMaxAccuracyMeters, 50);

  // 3. Low accuracy near boundary (D=85m, A=120m, R=100m -> D+A=205 > 100 & A > boundaryCap 50m): DENIED LOW_ACCURACY
  const uncertainBoundary = evaluateBranchAccuracyAndDistance({
    distanceMeters: 85,
    accuracyMeters: 120,
    allowedRadius: 100,
  });
  assert.equal(uncertainBoundary.allowed, false);
  assert.equal(uncertainBoundary.code, GEOFENCE_ERROR_CODES.LOW_ACCURACY);

  // 4. Accurate GPS near boundary (D=85m, A=20m, R=100m -> A <= boundaryCap 50m): ALLOWED
  const accurateBoundary = evaluateBranchAccuracyAndDistance({
    distanceMeters: 85,
    accuracyMeters: 20,
    allowedRadius: 100,
  });
  assert.equal(accurateBoundary.allowed, true);

  // 5. Coarse ISP/IP fix exceeding 1000m hard ceiling (A=1500m, even on R=3000m): DENIED LOW_ACCURACY
  const ispFix = evaluateBranchAccuracyAndDistance({
    distanceMeters: 50,
    accuracyMeters: 1500,
    allowedRadius: 3000,
  });
  assert.equal(ispFix.allowed, false);
  assert.equal(ispFix.code, GEOFENCE_ERROR_CODES.LOW_ACCURACY);

  // 6. Provably outside even with large uncertainty (D=800m, A=500m, R=100m -> D-A=300 > 100): DENIED OUT_OF_RANGE
  const provablyOutside = evaluateBranchAccuracyAndDistance({
    distanceMeters: 800,
    accuracyMeters: 500,
    allowedRadius: 100,
  });
  assert.equal(provablyOutside.allowed, false);
  assert.equal(provablyOutside.code, GEOFENCE_ERROR_CODES.OUT_OF_RANGE);
});
