import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import { hash } from "../src/common/security/index.js";
import {
  BranchStatusEnum,
  RoleEnum,
  UserStatusEnum,
} from "../src/common/enum/index.js";
import {
  ActivityLogModel,
  LoginHistoryModel,
  OtpModel,
  PharmacyModel,
  SessionModel,
  ShiftModel,
  StaffPharmacyModel,
  UserModel,
} from "../src/DB/models/index.js";
import { GEOFENCE_ERROR_CODES } from "../src/modules/geofence/geofence.service.js";
import { mailOutbox } from "../src/common/services/mail.service.js";

const app = createApp();
const PASSWORD = "Str0ng!Passw0rd";

const BRANCH_LAT = 30.0444;
const BRANCH_LNG = 31.2357;
const offsetLatMeters = (lat, meters) => lat + meters / 111_320;

/**
 * In-memory store backing REAL Mongoose Document instances (`new UserModel(...)`, etc.)
 * so the full Express router -> validation -> controller -> authentication.service ->
 * geofence.service -> authentication.middleware -> geofence.middleware -> globalErrorHandler
 * pipeline executes end-to-end with real Mongoose Documents (catching `{ ...doc }` spread bugs).
 */
async function createInMemoryAuthHarness() {
  const passwordHash = await hash(PASSWORD, 4);

  const superAdminId = new mongoose.Types.ObjectId();
  const ownerId = new mongoose.Types.ObjectId();
  const staffId = new mongoose.Types.ObjectId();
  const staffMfaId = new mongoose.Types.ObjectId();
  const branchId = new mongoose.Types.ObjectId();

  // REAL Mongoose Document instances (non-enumerable prototype getters for role, _id, ownerId!)
  const usersByEmail = new Map();
  const usersById = new Map();

  const registerUser = (data) => {
    const doc = new UserModel({
      status: UserStatusEnum.ACTIVE,
      passwordHash,
      failedLoginAttempts: 0,
      mfaEnabled: false,
      ...data,
    });
    usersByEmail.set(doc.email, doc);
    usersById.set(String(doc._id), doc);
    return doc;
  };

  const superAdmin = registerUser({
    _id: superAdminId,
    fullName: "Platform Super Admin",
    email: "sa@newlife.test",
    role: RoleEnum.SUPER_ADMIN,
    ownerId: null,
  });
  const owner = registerUser({
    _id: ownerId,
    fullName: "Dr. Pharmacy Owner",
    email: "owner@newlife.test",
    role: RoleEnum.OWNER,
    ownerId: ownerId,
  });
  const staff = registerUser({
    _id: staffId,
    fullName: "Cashier Mona",
    email: "staff@newlife.test",
    role: RoleEnum.STAFF,
    ownerId: ownerId,
    mfaEnabled: false,
  });
  const staffMfa = registerUser({
    _id: staffMfaId,
    fullName: "Pharmacist Tarek",
    email: "staff.mfa@newlife.test",
    role: RoleEnum.STAFF,
    ownerId: ownerId,
    mfaEnabled: true,
  });

  const branch = {
    _id: branchId,
    ownerId,
    name: "Cairo Central Branch",
    address: "15 Tahrir Sq, Cairo",
    phone: "+201001112233",
    status: BranchStatusEnum.ACTIVE,
    geofenceEnabled: true,
    allowedRadius: 100,
    location: { latitude: BRANCH_LAT, longitude: BRANCH_LNG },
    createdAt: new Date(),
  };

  const staffLinks = [
    { staffId, ownerId, branchId },
    { staffId: staffMfaId, ownerId, branchId },
  ];

  const sessions = [];
  const otps = new Map();
  const loginHistory = [];
  const activities = [];

  const originals = {
    userFindOne: UserModel.findOne,
    userFindById: UserModel.findById,
    userUpdateOne: UserModel.updateOne,
    staffFind: StaffPharmacyModel.find,
    staffAggregate: StaffPharmacyModel.aggregate,
    pharmacyFind: PharmacyModel.find,
    pharmacyCountDocuments: PharmacyModel.countDocuments,
    sessionCreate: SessionModel.create,
    sessionFindOne: SessionModel.findOne,
    sessionUpdateOne: SessionModel.updateOne,
    shiftFind: ShiftModel.find,
    otpCreate: OtpModel.create,
    otpFindById: OtpModel.findById,
    otpUpdateMany: OtpModel.updateMany,
    otpFindOneAndUpdate: OtpModel.findOneAndUpdate,
    otpUpdateOne: OtpModel.updateOne,
    loginHistoryCreate: LoginHistoryModel.create,
    activityCreate: ActivityLogModel.create,
  };

  // Mimic Mongoose query chaining (.select(), .lean(), .sort(), .skip(), .limit())
  const makeQuery = (result, { leanConverts = true } = {}) => {
    let isLean = false;
    const resolveValue = () => {
      if (!result) return null;
      if (isLean && leanConverts) {
        if (Array.isArray(result)) {
          return result.map((r) =>
            r && typeof r.toObject === "function" ? r.toObject() : { ...r },
          );
        }
        return typeof result.toObject === "function"
          ? result.toObject()
          : { ...result };
      }
      return result;
    };
    const q = {
      select() {
        return q;
      },
      populate() {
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

  UserModel.findOne = (filter) => {
    const email = filter?.email;
    const found = email ? usersByEmail.get(email) ?? null : null;
    // IMPORTANT: returns the REAL Mongoose Document when .lean() is NOT called (exact match to login())
    return makeQuery(found);
  };

  UserModel.findById = (id) => {
    const found = usersById.get(String(id)) ?? null;
    return makeQuery(found);
  };

  UserModel.updateOne = async () => ({ acknowledged: true });

  StaffPharmacyModel.find = (filter) => {
    const matched = staffLinks.filter((l) => {
      if (filter?.staffId && String(l.staffId) !== String(filter.staffId))
        return false;
      if (filter?.ownerId && String(l.ownerId) !== String(filter.ownerId))
        return false;
      return true;
    });
    return makeQuery(matched);
  };

  StaffPharmacyModel.aggregate = async () => [
    { _id: branchId, count: 2 },
  ];

  PharmacyModel.find = (filter) => {
    let ok = true;
    if (filter?.ownerId && String(branch.ownerId) !== String(filter.ownerId)) {
      ok = false;
    }
    if (filter?.status && branch.status !== filter.status) {
      ok = false;
    }
    if (filter?._id?.$in) {
      const allowed = new Set(filter._id.$in.map((id) => String(id)));
      if (!allowed.has(String(branch._id))) ok = false;
    }
    return makeQuery(ok ? [branch] : []);
  };

  PharmacyModel.countDocuments = async () => 1;

  SessionModel.create = async (doc) => {
    const record = {
      _id: new mongoose.Types.ObjectId(),
      lastActivityAt: new Date(),
      ...doc,
    };
    sessions.push(record);
    return record;
  };

  SessionModel.findOne = (filter) => {
    const found =
      sessions.find(
        (s) =>
          s.sessionTokenHash === filter.sessionTokenHash &&
          !s.revokedAt &&
          s.expiresAt > new Date(),
      ) ?? null;
    return makeQuery(found);
  };

  SessionModel.updateOne = async () => ({ acknowledged: true });
  ShiftModel.find = () => makeQuery([]);

  OtpModel.updateMany = async () => ({ acknowledged: true });
  OtpModel.create = async (doc) => {
    const record = {
      _id: new mongoose.Types.ObjectId(),
      attempts: 0,
      resendCount: 0,
      lastSentAt: new Date(),
      ...doc,
    };
    otps.set(String(record._id), record);
    return record;
  };
  OtpModel.findById = async (id) => otps.get(String(id)) ?? null;
  OtpModel.findOneAndUpdate = async (filter, update) => {
    const rec = otps.get(String(filter._id));
    if (!rec) return null;
    if (filter.usedAt?.$exists === false && rec.usedAt) return null;
    if (update.usedAt) rec.usedAt = update.usedAt;
    if (update.$inc?.attempts) rec.attempts += update.$inc.attempts;
    return rec;
  };
  OtpModel.updateOne = async (filter, update) => {
    const rec = otps.get(String(filter._id));
    if (rec && update.usedAt) rec.usedAt = update.usedAt;
    return { acknowledged: true };
  };

  LoginHistoryModel.create = async (doc) => {
    loginHistory.push(doc);
    return doc;
  };

  ActivityLogModel.create = async (doc) => {
    const entry = Array.isArray(doc) ? doc[0] : doc;
    activities.push(entry);
    return doc;
  };

  const restore = () => {
    UserModel.findOne = originals.userFindOne;
    UserModel.findById = originals.userFindById;
    UserModel.updateOne = originals.userUpdateOne;
    StaffPharmacyModel.find = originals.staffFind;
    StaffPharmacyModel.aggregate = originals.staffAggregate;
    PharmacyModel.find = originals.pharmacyFind;
    PharmacyModel.countDocuments = originals.pharmacyCountDocuments;
    SessionModel.create = originals.sessionCreate;
    SessionModel.findOne = originals.sessionFindOne;
    SessionModel.updateOne = originals.sessionUpdateOne;
    ShiftModel.find = originals.shiftFind;
    OtpModel.create = originals.otpCreate;
    OtpModel.findById = originals.otpFindById;
    OtpModel.updateMany = originals.otpUpdateMany;
    OtpModel.findOneAndUpdate = originals.otpFindOneAndUpdate;
    OtpModel.updateOne = originals.otpUpdateOne;
    LoginHistoryModel.create = originals.loginHistoryCreate;
    ActivityLogModel.create = originals.activityCreate;
  };

  return {
    superAdmin,
    owner,
    staff,
    staffMfa,
    branch,
    sessions,
    otps,
    loginHistory,
    activities,
    restore,
  };
}

test("End-to-End HTTP Auth & Geofencing Login Flow (All 9 Scenarios with Real Mongoose Documents)", async () => {
  const h = await createInMemoryAuthHarness();
  try {
    // -----------------------------------------------------------------------
    // Scenario 1: Owner login without browser location
    // -----------------------------------------------------------------------
    const ownerRes = await request(app)
      .post("/auth/login")
      .send({ email: h.owner.email, password: PASSWORD });

    assert.equal(ownerRes.status, 200, `Owner login failed: ${JSON.stringify(ownerRes.body)}`);
    assert.ok(ownerRes.body.data.access_token);
    assert.equal(ownerRes.body.data.redirectTo, "/owner/dashboard");
    const ownerToken = ownerRes.body.data.access_token;

    // -----------------------------------------------------------------------
    // Scenario 2: Super Admin login without browser location
    // -----------------------------------------------------------------------
    const saRes = await request(app)
      .post("/auth/login")
      .send({ email: h.superAdmin.email, password: PASSWORD });

    assert.equal(saRes.status, 200, `Super Admin login failed: ${JSON.stringify(saRes.body)}`);
    assert.ok(saRes.body.data.access_token);
    assert.equal(saRes.body.data.redirectTo, "/admin/dashboard");

    // -----------------------------------------------------------------------
    // Scenario 5: Staff login with missing location on geofenced branch
    // Must return GEOFENCE_LOCATION_REQUIRED with proper message (NEVER "Authentication context is required.")
    // -----------------------------------------------------------------------
    const sessionsBeforeMissing = h.sessions.length;
    const staffMissingRes = await request(app)
      .post("/auth/login")
      .send({ email: h.staff.email, password: PASSWORD });

    assert.equal(staffMissingRes.status, 403);
    assert.equal(staffMissingRes.body.code, GEOFENCE_ERROR_CODES.LOCATION_REQUIRED);
    assert.notEqual(
      staffMissingRes.body.message,
      "Authentication context is required.",
      "Mongoose document spread regression detected!",
    );
    assert.equal(h.sessions.length, sessionsBeforeMissing, "No session may be issued on geofence block");

    // -----------------------------------------------------------------------
    // Scenario 4: Staff login outside the branch radius
    // -----------------------------------------------------------------------
    const staffOutsideRes = await request(app)
      .post("/auth/login")
      .send({
        email: h.staff.email,
        password: PASSWORD,
        location: {
          latitude: offsetLatMeters(BRANCH_LAT, 500),
          longitude: BRANCH_LNG,
          accuracy: 15,
          timestamp: Date.now(),
        },
      });

    assert.equal(staffOutsideRes.status, 403);
    assert.equal(staffOutsideRes.body.code, GEOFENCE_ERROR_CODES.OUT_OF_RANGE);
    assert.equal(h.sessions.length, sessionsBeforeMissing);

    // -----------------------------------------------------------------------
    // Scenario 6: Staff login with stale OR inaccurate location
    // -----------------------------------------------------------------------
    const staffStaleRes = await request(app)
      .post("/auth/login")
      .send({
        email: h.staff.email,
        password: PASSWORD,
        location: {
          latitude: BRANCH_LAT,
          longitude: BRANCH_LNG,
          accuracy: 15,
          timestamp: Date.now() - 600_000, // 10 minutes stale
        },
      });

    assert.equal(staffStaleRes.status, 403);
    assert.equal(staffStaleRes.body.code, GEOFENCE_ERROR_CODES.LOCATION_STALE);

    const staffUnusableAccRes = await request(app)
      .post("/auth/login")
      .send({
        email: h.staff.email,
        password: PASSWORD,
        location: {
          latitude: BRANCH_LAT,
          longitude: BRANCH_LNG,
          accuracy: 10_000, // > 5000m hard ceiling (completely unusable)
          timestamp: Date.now(),
        },
      });

    assert.equal(staffUnusableAccRes.status, 403);
    assert.equal(staffUnusableAccRes.body.code, GEOFENCE_ERROR_CODES.LOW_ACCURACY);
    assert.equal(h.sessions.length, sessionsBeforeMissing);

    // Coordinates inside branch radius with accuracy > 200m (e.g. ±500m desktop reading) -> ALLOWED
    const staffDesktopAccInsideRes = await request(app)
      .post("/auth/login")
      .send({
        email: h.staff.email,
        password: PASSWORD,
        location: {
          latitude: BRANCH_LAT,
          longitude: BRANCH_LNG,
          accuracy: 500,
          timestamp: Date.now(),
        },
      });

    assert.equal(staffDesktopAccInsideRes.status, 200);
    assert.ok(staffDesktopAccInsideRes.body.data.access_token);

    // -----------------------------------------------------------------------
    // Scenario 3: Staff login with valid location inside assigned branch radius
    // -----------------------------------------------------------------------
    const insideLocation = {
      latitude: offsetLatMeters(BRANCH_LAT, 25),
      longitude: BRANCH_LNG,
      accuracy: 12,
      timestamp: Date.now(),
    };
    const staffInsideRes = await request(app)
      .post("/auth/login")
      .send({
        email: h.staff.email,
        password: PASSWORD,
        location: insideLocation,
      });

    assert.equal(
      staffInsideRes.status,
      200,
      `Expected 200 for in-range Staff login, got ${staffInsideRes.status}: ${JSON.stringify(staffInsideRes.body)}`,
    );
    assert.ok(staffInsideRes.body.data.access_token);
    assert.equal(staffInsideRes.body.data.redirectTo, "/staff/dashboard");
    const staffToken = staffInsideRes.body.data.access_token;

    // -----------------------------------------------------------------------
    // Scenario 7: Staff OTP verification (geofence check before burning OTP)
    // -----------------------------------------------------------------------
    const mfaStartRes = await request(app)
      .post("/auth/login")
      .send({
        email: h.staffMfa.email,
        password: PASSWORD,
        location: insideLocation,
      });

    assert.equal(mfaStartRes.status, 200);
    assert.equal(mfaStartRes.body.data.mfaRequired, true);
    const challengeId = mfaStartRes.body.data.challengeId;
    const mail = mailOutbox[mailOutbox.length - 1];
    const otpCode = /(\d{6})/.exec(mail.text)[1];

    // 7a: Submit valid OTP WITHOUT location -> 403 GEOFENCE_LOCATION_REQUIRED, OTP MUST NOT BE BURNED
    const otpNoLocRes = await request(app)
      .post("/auth/verify-otp")
      .send({ challengeId, otp: otpCode });

    assert.equal(otpNoLocRes.status, 403);
    assert.equal(otpNoLocRes.body.code, GEOFENCE_ERROR_CODES.LOCATION_REQUIRED);
    assert.equal(
      h.otps.get(String(challengeId)).usedAt,
      undefined,
      "OTP must NOT be consumed when geofence verification blocks before session creation",
    );

    // 7b: Retry SAME valid OTP WITH valid location -> 200, session created, OTP now consumed
    const otpValidRes = await request(app)
      .post("/auth/verify-otp")
      .send({
        challengeId,
        otp: otpCode,
        location: { ...insideLocation, timestamp: Date.now() },
      });

    assert.equal(
      otpValidRes.status,
      200,
      `Staff OTP retry with location failed: ${JSON.stringify(otpValidRes.body)}`,
    );
    assert.ok(otpValidRes.body.data.access_token);
    assert.ok(h.otps.get(String(challengeId)).usedAt);

    // -----------------------------------------------------------------------
    // Scenario 8: Staff protected API request after successful login
    // -----------------------------------------------------------------------
    const staffProtectedOk = await request(app)
      .get("/branches")
      .set("Authorization", `Bearer ${staffToken}`)
      .set("X-User-Latitude", String(insideLocation.latitude))
      .set("X-User-Longitude", String(insideLocation.longitude))
      .set("X-User-Location-Accuracy", "12")
      .set("X-User-Location-Timestamp", String(Date.now()));

    assert.equal(
      staffProtectedOk.status,
      200,
      `Expected 200 for in-range Staff protected API, got ${staffProtectedOk.status}: ${JSON.stringify(staffProtectedOk.body)}`,
    );
    // Verify Staff never receives raw branch coordinates
    const returnedBranches = staffProtectedOk.body.data.data;
    assert.equal(returnedBranches.length, 1);
    assert.equal("location" in returnedBranches[0], false);
    assert.equal(returnedBranches[0].geofenceEnabled, true);

    // Owner protected API request WITHOUT location headers succeeds and DOES receive coordinates
    const ownerProtectedOk = await request(app)
      .get("/branches")
      .set("Authorization", `Bearer ${ownerToken}`);
    assert.equal(ownerProtectedOk.status, 200);
    assert.deepEqual(ownerProtectedOk.body.data.data[0].location, {
      latitude: BRANCH_LAT,
      longitude: BRANCH_LNG,
    });

    // -----------------------------------------------------------------------
    // Scenario 9: Staff API request without valid Geofence context
    // -----------------------------------------------------------------------
    // 9a: Missing location headers -> 403 GEOFENCE_LOCATION_REQUIRED
    const staffNoHeaders = await request(app)
      .get("/branches")
      .set("Authorization", `Bearer ${staffToken}`);
    assert.equal(staffNoHeaders.status, 403);
    assert.equal(staffNoHeaders.body.code, GEOFENCE_ERROR_CODES.LOCATION_REQUIRED);

    // 9b: Out-of-range headers -> 403 GEOFENCE_OUT_OF_RANGE
    const staffOutHeaders = await request(app)
      .get("/branches")
      .set("Authorization", `Bearer ${staffToken}`)
      .set("X-User-Latitude", String(offsetLatMeters(BRANCH_LAT, 800)))
      .set("X-User-Longitude", String(BRANCH_LNG))
      .set("X-User-Location-Accuracy", "15")
      .set("X-User-Location-Timestamp", String(Date.now()));
    assert.equal(staffOutHeaders.status, 403);
    assert.equal(staffOutHeaders.body.code, GEOFENCE_ERROR_CODES.OUT_OF_RANGE);

    // 9c: /auth/geofence/verify & /auth/logout remain reachable (`skipGeofence: true`)
    const verifyRes = await request(app)
      .post("/auth/geofence/verify")
      .set("Authorization", `Bearer ${staffToken}`)
      .send({ location: { ...insideLocation, timestamp: Date.now() } });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.body.data.allowed, true);
  } finally {
    h.restore();
  }
});
