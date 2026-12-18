import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import { hash } from "../src/common/security/index.js";
import {
  ActivityActionEnum,
  BranchStatusEnum,
  RoleEnum,
  UserStatusEnum,
} from "../src/common/enum/index.js";
import {
  ActivityLogModel,
  LoginHistoryModel,
  PharmacyModel,
  SessionModel,
  ShiftModel,
  StaffPharmacyModel,
  SubscriptionModel,
  UserModel,
} from "../src/DB/models/index.js";
import { GEOFENCE_ERROR_CODES } from "../src/modules/geofence/geofence.service.js";

const app = createApp();
const PASSWORD = "Str0ng!Passw0rd";

const BRANCH_A_LAT = 30.0444;
const BRANCH_A_LNG = 31.2357;
const BRANCH_B_LAT = 30.09;
const BRANCH_B_LNG = 31.33;
const offsetLatMeters = (lat, meters) => lat + meters / 111_320;

async function createBranchAdminHarness() {
  const passwordHash = await hash(PASSWORD, 4);

  const superAdminId = new mongoose.Types.ObjectId();
  const ownerId = new mongoose.Types.ObjectId();
  const staffGeoOnId = new mongoose.Types.ObjectId();
  const staffGeoOffId = new mongoose.Types.ObjectId();
  const staffLegacyId = new mongoose.Types.ObjectId();
  const branchAId = new mongoose.Types.ObjectId();
  const branchBId = new mongoose.Types.ObjectId();
  const branchNoCoordsId = new mongoose.Types.ObjectId();

  const usersById = new Map();
  const staffLinks = [];
  const sessions = [];
  const activities = [];

  const attachUserSave = (doc) => {
    doc.save = async () => {
      usersById.set(String(doc._id), doc);
      return doc;
    };
    return doc;
  };

  const registerUser = (data) => {
    const doc = attachUserSave(
      new UserModel({
        status: UserStatusEnum.ACTIVE,
        passwordHash,
        failedLoginAttempts: 0,
        mfaEnabled: false,
        ...data,
      }),
    );
    usersById.set(String(doc._id), doc);
    return doc;
  };

  registerUser({
    _id: superAdminId,
    fullName: "Platform Super Admin",
    email: "sa.ba@newlife.test",
    role: RoleEnum.SUPER_ADMIN,
    ownerId: null,
  });
  registerUser({
    _id: ownerId,
    fullName: "Dr. Owner Main",
    email: "owner.ba@newlife.test",
    role: RoleEnum.OWNER,
    ownerId,
  });
  registerUser({
    _id: staffGeoOnId,
    fullName: "Staff Geo On",
    email: "staff.on@newlife.test",
    role: RoleEnum.STAFF,
    ownerId,
    geofenceEnabled: true,
    permissions: { canAccessPos: true, canCreateSales: true },
  });
  registerUser({
    _id: staffGeoOffId,
    fullName: "Staff Geo Off",
    email: "staff.off@newlife.test",
    role: RoleEnum.STAFF,
    ownerId,
    geofenceEnabled: false,
    permissions: { canAccessPos: true, canCreateSales: true, canManageSettings: false },
  });
  registerUser({
    _id: staffLegacyId,
    fullName: "Staff Legacy Null",
    email: "staff.legacy@newlife.test",
    role: RoleEnum.STAFF,
    ownerId,
    geofenceEnabled: null,
  });

  const branches = [
    {
      _id: branchAId,
      ownerId,
      name: "Branch A - Downtown",
      address: "10 Tahrir St",
      phone: "+201001111111",
      status: BranchStatusEnum.ACTIVE,
      geofenceEnabled: true,
      allowedRadius: 100,
      location: { latitude: BRANCH_A_LAT, longitude: BRANCH_A_LNG },
      createdAt: new Date(),
    },
    {
      _id: branchBId,
      ownerId,
      name: "Branch B - Heliopolis",
      address: "20 Korba St",
      phone: "+201002222222",
      status: BranchStatusEnum.ACTIVE,
      geofenceEnabled: true,
      allowedRadius: 100,
      location: { latitude: BRANCH_B_LAT, longitude: BRANCH_B_LNG },
      createdAt: new Date(),
    },
    {
      _id: branchNoCoordsId,
      ownerId,
      name: "Branch C - Unconfigured",
      address: "30 Maadi St",
      phone: "+201003333333",
      status: BranchStatusEnum.ACTIVE,
      geofenceEnabled: false,
      allowedRadius: 100,
      location: { latitude: null, longitude: null },
      createdAt: new Date(),
    },
  ];

  staffLinks.push(
    { staffId: staffGeoOnId, ownerId, branchId: branchAId },
    { staffId: staffGeoOffId, ownerId, branchId: branchAId },
    { staffId: staffLegacyId, ownerId, branchId: branchAId },
  );

  const originals = {
    startSession: mongoose.startSession,
    tx: mongoose.connection.transaction,
    userFind: UserModel.find,
    userFindOne: UserModel.findOne,
    userFindById: UserModel.findById,
    userCountDocuments: UserModel.countDocuments,
    userExists: UserModel.exists,
    userCreate: UserModel.create,
    userUpdateOne: UserModel.updateOne,
    staffFind: StaffPharmacyModel.find,
    staffCreate: StaffPharmacyModel.create,
    staffDeleteMany: StaffPharmacyModel.deleteMany,
    staffAggregate: StaffPharmacyModel.aggregate,
    pharmacyFind: PharmacyModel.find,
    pharmacyFindOne: PharmacyModel.findOne,
    pharmacyCountDocuments: PharmacyModel.countDocuments,
    sessionCreate: SessionModel.create,
    sessionFindOne: SessionModel.findOne,
    sessionUpdateOne: SessionModel.updateOne,
    sessionUpdateMany: SessionModel.updateMany,
    shiftFind: ShiftModel.find,
    subscriptionFindOne: SubscriptionModel.findOne,
    loginHistoryCreate: LoginHistoryModel.create,
    activityCreate: ActivityLogModel.create,
    activityFind: ActivityLogModel.find,
  };

  // Transaction helper stub for offline unit test execution
  mongoose.startSession = async () => ({
    async withTransaction(fn) {
      return fn();
    },
    async endSession() {},
  });
  mongoose.connection.transaction = async (fn) => fn(null);

  const matchObj = (doc, filter = {}) => {
    for (const [k, v] of Object.entries(filter)) {
      if (v === undefined) continue;
      if (k === "$or") continue;
      const actual = doc[k];
      if (v && typeof v === "object" && !mongoose.isValidObjectId(v)) {
        if ("$in" in v) {
          if (!v.$in.map(String).includes(String(actual))) return false;
        } else if ("$gt" in v) {
          if (!actual || new Date(actual) <= new Date(v.$gt)) return false;
        } else if ("$exists" in v) {
          const exists = actual !== undefined && actual !== null;
          if (Boolean(v.$exists) !== exists) return false;
        } else if (String(actual) !== String(v)) {
          return false;
        }
      } else if (typeof v === "boolean") {
        if (actual !== v) return false;
      } else if (String(actual) !== String(v)) {
        return false;
      }
    }
    return true;
  };

  const makeQuery = (result) => {
    let isLean = false;
    const popFields = [];
    const resolveValue = () => {
      if (!result) return null;
      const toOut = (item) => {
        if (!item) return null;
        const base =
          isLean && typeof item.toObject === "function"
            ? item.toObject()
            : isLean
              ? { ...item }
              : item;
        if (isLean && popFields.includes("branchId") && base.branchId) {
          const b = branches.find(
            (br) => String(br._id) === String(base.branchId._id ?? base.branchId),
          );
          if (b) {
            base.branchId = {
              _id: b._id,
              name: b.name,
              address: b.address,
              status: b.status,
              geofenceEnabled: b.geofenceEnabled,
            };
          }
        }
        return base;
      };
      return Array.isArray(result) ? result.map(toOut) : toOut(result);
    };
    const q = {
      select() {
        return q;
      },
      populate(field) {
        popFields.push(field);
        return q;
      },
      session() {
        return q;
      },
      sort() {
        return q;
      },
      skip() {
        return q;
      },
      limit() {
        return q;
      },
      lean() {
        isLean = true;
        return q;
      },
      then(resolve, reject) {
        return Promise.resolve(resolveValue()).then(resolve, reject);
      },
    };
    return q;
  };

  UserModel.find = (filter = {}) =>
    makeQuery(Array.from(usersById.values()).filter((u) => matchObj(u, filter)));
  UserModel.findOne = (filter = {}) => {
    const found =
      Array.from(usersById.values()).find((u) => {
        if (filter.email) {
          return u.email === filter.email.toLowerCase();
        }
        return matchObj(u, filter);
      }) ?? null;
    return makeQuery(found);
  };
  UserModel.findById = (id) => makeQuery(usersById.get(String(id)) ?? null);
  UserModel.countDocuments = (filter = {}) =>
    makeQuery(
      Array.from(usersById.values()).filter((u) => matchObj(u, filter)).length,
    );
  UserModel.exists = async (filter = {}) => {
    const found = Array.from(usersById.values()).find((u) =>
      filter.email ? u.email === filter.email.toLowerCase() : matchObj(u, filter),
    );
    return found ? { _id: found._id } : null;
  };
  UserModel.create = async (docs) => {
    const arr = Array.isArray(docs) ? docs : [docs];
    const created = arr.map((d) => registerUser(d));
    return Array.isArray(docs) ? created : created[0];
  };
  UserModel.updateOne = async () => ({ acknowledged: true, modifiedCount: 1 });

  StaffPharmacyModel.find = (filter = {}) =>
    makeQuery(staffLinks.filter((l) => matchObj(l, filter)));
  StaffPharmacyModel.create = async (docs) => {
    const arr = Array.isArray(docs) ? docs : [docs];
    for (const d of arr) staffLinks.push({ ...d });
    return docs;
  };
  StaffPharmacyModel.deleteMany = async (filter = {}) => {
    for (let i = staffLinks.length - 1; i >= 0; i -= 1) {
      if (matchObj(staffLinks[i], filter)) staffLinks.splice(i, 1);
    }
    return { acknowledged: true };
  };
  StaffPharmacyModel.aggregate = async () => [];

  PharmacyModel.find = (filter = {}) =>
    makeQuery(branches.filter((b) => matchObj(b, filter)));
  PharmacyModel.findOne = (filter = {}) =>
    makeQuery(branches.find((b) => matchObj(b, filter)) ?? null);
  PharmacyModel.countDocuments = (filter = {}) =>
    makeQuery(branches.filter((b) => matchObj(b, filter)).length);

  SessionModel.create = async (doc) => {
    const rec = { _id: new mongoose.Types.ObjectId(), ...doc };
    sessions.push(rec);
    return rec;
  };
  SessionModel.findOne = (filter = {}) => {
    const found =
      sessions.find(
        (s) =>
          (!filter.sessionTokenHash ||
            s.sessionTokenHash === filter.sessionTokenHash) &&
          (!filter.revokedAt || !s.revokedAt),
      ) ?? null;
    return makeQuery(found);
  };
  SessionModel.updateOne = async () => ({ acknowledged: true });
  SessionModel.updateMany = async () => ({ acknowledged: true });

  ShiftModel.find = () => makeQuery([]);
  SubscriptionModel.findOne = (filter = {}) =>
    makeQuery({
      _id: new mongoose.Types.ObjectId(),
      ownerId: filter.ownerId ?? ownerId,
      status: "active",
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
      graceEndsAt: new Date(Date.now() + 37 * 86_400_000),
      planSnapshot: {
        name: "Pro",
        maxBranches: 10,
        maxStaff: 20,
        features: { ocr: true, whatsapp: true, multiBranchAnalytics: true },
      },
    });

  LoginHistoryModel.create = async (d) => d;
  ActivityLogModel.create = async (d) => {
    if (Array.isArray(d)) activities.push(...d);
    else activities.push(d);
    return d;
  };
  ActivityLogModel.find = () => makeQuery([]);

  const restore = () => {
    mongoose.startSession = originals.startSession;
    mongoose.connection.transaction = originals.tx;
    UserModel.find = originals.userFind;
    UserModel.findOne = originals.userFindOne;
    UserModel.findById = originals.userFindById;
    UserModel.countDocuments = originals.userCountDocuments;
    UserModel.exists = originals.userExists;
    UserModel.create = originals.userCreate;
    UserModel.updateOne = originals.userUpdateOne;
    StaffPharmacyModel.find = originals.staffFind;
    StaffPharmacyModel.create = originals.staffCreate;
    StaffPharmacyModel.deleteMany = originals.staffDeleteMany;
    StaffPharmacyModel.aggregate = originals.staffAggregate;
    PharmacyModel.find = originals.pharmacyFind;
    PharmacyModel.findOne = originals.pharmacyFindOne;
    PharmacyModel.countDocuments = originals.pharmacyCountDocuments;
    SessionModel.create = originals.sessionCreate;
    SessionModel.findOne = originals.sessionFindOne;
    SessionModel.updateOne = originals.sessionUpdateOne;
    SessionModel.updateMany = originals.sessionUpdateMany;
    ShiftModel.find = originals.shiftFind;
    SubscriptionModel.findOne = originals.subscriptionFindOne;
    LoginHistoryModel.create = originals.loginHistoryCreate;
    ActivityLogModel.create = originals.activityCreate;
    ActivityLogModel.find = originals.activityFind;
  };

  const loginAs = (email, location) =>
    request(app)
      .post("/auth/login")
      .send({ email, password: PASSWORD, ...(location ? { location } : {}) });

  return {
    ids: {
      superAdminId,
      ownerId,
      staffGeoOnId,
      staffGeoOffId,
      staffLegacyId,
      branchAId,
      branchBId,
      branchNoCoordsId,
    },
    activities,
    loginAs,
    restore,
  };
}

test("Scenarios 1–15: Branch Admin RBAC, Branch Isolation, Per-User Optional Geofencing & Anti-Escalation", async () => {
  const h = await createBranchAdminHarness();
  try {
    // 13. Owner & Super Admin retain their existing exempt behavior without location
    const ownerRes = await h.loginAs("owner.ba@newlife.test");
    assert.equal(ownerRes.status, 200);
    const ownerToken = ownerRes.body.data.access_token;

    const saRes = await h.loginAs("sa.ba@newlife.test");
    assert.equal(saRes.status, 200);
    const saToken = saRes.body.data.access_token;

    // Super Admin cannot call Owner staff management endpoints (platform isolation)
    const saStaffAttempt = await request(app)
      .get("/staff")
      .set("Authorization", `Bearer ${saToken}`);
    assert.equal(saStaffAttempt.status, 403);

    // 1. Owner creates a Branch Admin assigned to Branch A with limited granular permissions & Geofencing enabled
    const createBaRes = await request(app)
      .post("/staff")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({
        fullName: "Branch Admin Salma",
        email: "badmin.salma@newlife.test",
        password: PASSWORD,
        confirmPassword: PASSWORD,
        role: RoleEnum.BRANCH_ADMIN,
        geofenceEnabled: true,
        branchIds: [String(h.ids.branchAId)],
        permissions: {
          canAccessPos: true,
          canCreateSales: true,
          canManageSettings: false,
        },
      });
    assert.equal(createBaRes.status, 201);
    const branchAdminId = createBaRes.body.data._id;
    assert.equal(createBaRes.body.data.role, RoleEnum.BRANCH_ADMIN);
    assert.equal(createBaRes.body.data.geofenceEnabled, true);

    // 9 & 11. Geofencing-enabled Branch Admin: missing location -> 403; outside Branch A -> 403 OUT_OF_RANGE
    const baMissingLoc = await h.loginAs("badmin.salma@newlife.test");
    assert.equal(baMissingLoc.status, 403);
    assert.equal(baMissingLoc.body.code, GEOFENCE_ERROR_CODES.LOCATION_REQUIRED);

    const baOutsideLoc = await h.loginAs("badmin.salma@newlife.test", {
      latitude: offsetLatMeters(BRANCH_A_LAT, 400),
      longitude: BRANCH_A_LNG,
      accuracy: 15,
      timestamp: Date.now(),
    });
    assert.equal(baOutsideLoc.status, 403);
    assert.equal(baOutsideLoc.body.code, GEOFENCE_ERROR_CODES.OUT_OF_RANGE);

    // 2. Branch Admin logs in inside Branch A and accesses their authorized Branch A
    const insideA = {
      latitude: BRANCH_A_LAT,
      longitude: BRANCH_A_LNG,
      accuracy: 12,
      timestamp: Date.now(),
    };
    const baLoginOk = await h.loginAs("badmin.salma@newlife.test", insideA);
    assert.equal(baLoginOk.status, 200);
    assert.equal(baLoginOk.body.data.user.role, RoleEnum.BRANCH_ADMIN);
    assert.equal(baLoginOk.body.data.user.geofenceEnabled, true);
    const baToken = baLoginOk.body.data.access_token;

    const baBranchesRes = await request(app)
      .get("/branches")
      .set("Authorization", `Bearer ${baToken}`)
      .set("X-User-Latitude", String(insideA.latitude))
      .set("X-User-Longitude", String(insideA.longitude))
      .set("X-User-Location-Accuracy", String(insideA.accuracy))
      .set("X-User-Location-Timestamp", String(insideA.timestamp));
    assert.equal(baBranchesRes.status, 200);
    // 3. Branch isolation: Branch Admin only sees Branch A (NOT Branch B) and never sees raw branch coordinates
    assert.equal(baBranchesRes.body.data.data.length, 1);
    assert.equal(baBranchesRes.body.data.data[0]._id, String(h.ids.branchAId));
    assert.equal(baBranchesRes.body.data.data[0].location, undefined);

    // Branch Admin attempting to target unassigned Branch B via settings/branch endpoint -> 403
    const baUnassignedBranch = await request(app)
      .get(`/branches/${h.ids.branchBId}/geofence`)
      .set("Authorization", `Bearer ${baToken}`)
      .set("X-User-Latitude", String(insideA.latitude))
      .set("X-User-Longitude", String(insideA.longitude))
      .set("X-User-Location-Accuracy", String(insideA.accuracy))
      .set("X-User-Location-Timestamp", String(insideA.timestamp));
    assert.equal(baUnassignedBranch.status, 403);

    // 4 & 15. Anti-escalation: Branch Admin cannot access Owner staff routes, cannot toggle own geofence, and cannot inject role/geofence via /auth/profile
    const baStaffList = await request(app)
      .get("/staff")
      .set("Authorization", `Bearer ${baToken}`)
      .set("X-User-Latitude", String(insideA.latitude))
      .set("X-User-Longitude", String(insideA.longitude))
      .set("X-User-Location-Accuracy", String(insideA.accuracy))
      .set("X-User-Location-Timestamp", String(insideA.timestamp));
    assert.equal(baStaffList.status, 403);

    const baSelfGeofence = await request(app)
      .patch(`/staff/${branchAdminId}/geofence`)
      .set("Authorization", `Bearer ${baToken}`)
      .set("X-User-Latitude", String(insideA.latitude))
      .set("X-User-Longitude", String(insideA.longitude))
      .set("X-User-Location-Accuracy", String(insideA.accuracy))
      .set("X-User-Location-Timestamp", String(insideA.timestamp))
      .send({ geofenceEnabled: false });
    assert.equal(baSelfGeofence.status, 403);

    const baProfileTamper = await request(app)
      .patch("/auth/profile")
      .set("Authorization", `Bearer ${baToken}`)
      .set("X-User-Latitude", String(insideA.latitude))
      .set("X-User-Longitude", String(insideA.longitude))
      .set("X-User-Location-Accuracy", String(insideA.accuracy))
      .set("X-User-Location-Timestamp", String(insideA.timestamp))
      .send({ role: "owner", geofenceEnabled: false });
    assert.equal(baProfileTamper.status, 400);

    // Granular permissions enforced (canManageSettings is false -> PATCH /settings/business rejected 403)
    const baNoSettingsPerm = await request(app)
      .patch("/settings/business")
      .set("Authorization", `Bearer ${baToken}`)
      .set("X-User-Latitude", String(insideA.latitude))
      .set("X-User-Longitude", String(insideA.longitude))
      .set("X-User-Location-Accuracy", String(insideA.accuracy))
      .set("X-User-Location-Timestamp", String(insideA.timestamp))
      .send({ lowStockThreshold: 5 });
    assert.equal(baNoSettingsPerm.status, 403);

    // 5 & 8. Owner updates Branch Admin permissions & disables Geofencing for Branch Admin independently
    const ownerUpdateBa = await request(app)
      .patch(`/staff/${branchAdminId}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({
        geofenceEnabled: false,
        permissions: { canApprovePurchases: true, canManageSettings: false },
      });
    assert.equal(ownerUpdateBa.status, 200);
    assert.equal(ownerUpdateBa.body.data.geofenceEnabled, false);
    assert.equal(ownerUpdateBa.body.data.permissions.canApprovePurchases, true);

    // Branch Admin can now log in WITHOUT location!
    const baLoginNoLoc = await h.loginAs("badmin.salma@newlife.test");
    assert.equal(baLoginNoLoc.status, 200);

    // 6, 7, 10, 12. Same branch (Branch A): Staff Geo Off logs in without location while Staff Geo On is blocked without location
    const staffOffLogin = await h.loginAs("staff.off@newlife.test");
    assert.equal(staffOffLogin.status, 200);
    const staffOffToken = staffOffLogin.body.data.access_token;

    const staffOnBlocked = await h.loginAs("staff.on@newlife.test");
    assert.equal(staffOnBlocked.status, 403);
    assert.equal(staffOnBlocked.body.code, GEOFENCE_ERROR_CODES.LOCATION_REQUIRED);

    // Geofencing-disabled Staff STILL cannot access unassigned Branch B or Owner routes (branch & RBAC isolation preserved)
    const staffOffBranches = await request(app)
      .get("/branches")
      .set("Authorization", `Bearer ${staffOffToken}`);
    assert.equal(staffOffBranches.status, 200);
    assert.equal(staffOffBranches.body.data.data.length, 1);
    assert.equal(staffOffBranches.body.data.data[0]._id, String(h.ids.branchAId));

    const staffOffOwnerRoute = await request(app)
      .get("/staff")
      .set("Authorization", `Bearer ${staffOffToken}`);
    assert.equal(staffOffOwnerRoute.status, 403);

    // Owner toggles Staff Geo Off -> ON via dedicated PATCH /staff/:id/geofence endpoint
    const enableStaffOff = await request(app)
      .patch(`/staff/${h.ids.staffGeoOffId}/geofence`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ geofenceEnabled: true });
    assert.equal(enableStaffOff.status, 200);
    assert.equal(enableStaffOff.body.data.geofenceEnabled, true);

    const staffNowBlocked = await h.loginAs("staff.off@newlife.test");
    assert.equal(staffNowBlocked.status, 403);
    assert.equal(staffNowBlocked.body.code, GEOFENCE_ERROR_CODES.LOCATION_REQUIRED);

    // 14. Existing legacy user (geofenceEnabled: null) on geofenced Branch A retains backward-compatible Geofencing protection
    const legacyBlocked = await h.loginAs("staff.legacy@newlife.test");
    assert.equal(legacyBlocked.status, 403);
    assert.equal(legacyBlocked.body.code, GEOFENCE_ERROR_CODES.LOCATION_REQUIRED);

    // Fail-safe check: User with geofenceEnabled: true assigned ONLY to unconfigured Branch C -> GEOFENCE_NOT_CONFIGURED
    const unconfiguredBa = await request(app)
      .post("/staff")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({
        fullName: "Admin Branch C",
        email: "badmin.c@newlife.test",
        password: PASSWORD,
        confirmPassword: PASSWORD,
        role: RoleEnum.BRANCH_ADMIN,
        geofenceEnabled: true,
        branchIds: [String(h.ids.branchNoCoordsId)],
      });
    assert.equal(unconfiguredBa.status, 201);

    const unconfiguredLogin = await h.loginAs("badmin.c@newlife.test", insideA);
    assert.equal(unconfiguredLogin.status, 403);
    assert.equal(
      unconfiguredLogin.body.code,
      GEOFENCE_ERROR_CODES.NOT_CONFIGURED,
    );

    // Verify audit logs captured role/geofence updates
    const geoAuditLogs = h.activities.filter(
      (a) => a.action === ActivityActionEnum.USER_GEOFENCE_UPDATED,
    );
    assert.ok(geoAuditLogs.length >= 2);
  } finally {
    h.restore();
  }
});
