import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { unlink } from "node:fs/promises";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../src/app.js";
import {
  FileCategoryEnum,
  MarketplaceCategoryEnum,
  MarketplaceConditionEnum,
  MarketplaceListingStatusEnum,
  MarketplacePriceBasisEnum,
  MarketplacePriceTypeEnum,
  RoleEnum,
  UserStatusEnum,
} from "../src/common/enum/index.js";
import { hashSessionToken } from "../src/common/security/index.js";
import {
  ActivityLogModel,
  FileModel,
  MarketplaceListingModel,
  PharmacyModel,
  SessionModel,
  SettingModel,
  StaffPharmacyModel,
  UserModel,
} from "../src/DB/models/index.js";
import {
  resolvePrivateFilePath,
  savePrivateFile,
} from "../src/middleware/uploadFiles.middleware.js";
import {
  computeEffectiveListingStatus,
  createMarketplaceListing,
  deleteMarketplaceListing,
  getMarketplaceListingById,
  listMarketplaceFeed,
  listMyMarketplaceListings,
  MARKETPLACE_UPLOAD_SUBDIR,
  serializeMarketplaceListing,
  updateMarketplaceListing,
  updateMarketplaceListingStatus,
} from "../src/modules/marketplace/marketplace.service.js";

const app = createApp();

/**
 * Deterministic in-memory repository for unit testing all Marketplace rules
 * (cross-owner visibility, draft privacy, strict ownership, search/filter/sort,
 * expiration lifecycle, and zero inventory coupling).
 */
function createInMemoryMarketplaceRepo() {
  const docs = new Map();

  const matchesFilter = (doc, filter) => {
    if (!filter || Object.keys(filter).length === 0) return true;
    for (const [key, cond] of Object.entries(filter)) {
      if (key === "$and") {
        if (!cond.every((sub) => matchesFilter(doc, sub))) return false;
        continue;
      }
      if (key === "$or") {
        if (!cond.some((sub) => matchesFilter(doc, sub))) return false;
        continue;
      }
      const val = key.includes(".")
        ? key.split(".").reduce((acc, k) => (acc ? acc[k] : undefined), doc)
        : doc[key];

      if (cond instanceof RegExp) {
        if (!cond.test(String(val ?? ""))) return false;
      } else if (cond && typeof cond === "object" && !(cond instanceof Date) && !mongoose.isValidObjectId(cond)) {
        if ("$ne" in cond && String(val ?? "") === String(cond.$ne ?? "")) return false;
        if ("$nin" in cond && cond.$nin.includes(val)) return false;
        if ("$gt" in cond) {
          if (val == null || new Date(val).getTime() <= new Date(cond.$gt).getTime()) return false;
        }
        if ("$lte" in cond) {
          if (cond.$lte instanceof Date) {
            if (val == null || new Date(val).getTime() > cond.$lte.getTime()) return false;
          } else if (val == null || val > cond.$lte) {
            return false;
          }
        }
        if ("$gte" in cond && (val == null || val < cond.$gte)) return false;
      } else {
        if (String(val ?? "") !== String(cond ?? "")) return false;
      }
    }
    return true;
  };

  const sortDocs = (arr, sortSpec = {}) => {
    const entries = Object.entries(sortSpec);
    return [...arr].sort((a, b) => {
      for (const [k, dir] of entries) {
        const av = a[k] instanceof Date ? a[k].getTime() : a[k] ?? 0;
        const bv = b[k] instanceof Date ? b[k].getTime() : b[k] ?? 0;
        if (av !== bv) return av > bv ? dir : -dir;
      }
      return 0;
    });
  };

  return {
    docs,
    async create(payload) {
      const now = new Date();
      const doc = {
        _id: new mongoose.Types.ObjectId(),
        viewsCount: 0,
        createdAt: now,
        updatedAt: now,
        ...payload,
      };
      docs.set(String(doc._id), doc);
      return doc;
    },
    async findById(id) {
      return docs.get(String(id)) ?? null;
    },
    async findPaged({ filter, sort, skip, limit }) {
      const matched = [...docs.values()].filter((d) => matchesFilter(d, filter));
      return sortDocs(matched, sort).slice(skip, skip + limit);
    },
    async count(filter) {
      return [...docs.values()].filter((d) => matchesFilter(d, filter)).length;
    },
    async distinctLocations(filter) {
      const matched = [...docs.values()].filter((d) => matchesFilter(d, filter));
      return [...new Set(matched.map((d) => d.cityOrGovernorate).filter(Boolean))];
    },
    async updateByIdAndOwner(id, ownerId, update) {
      const existing = docs.get(String(id));
      if (!existing || String(existing.ownerId) !== String(ownerId)) return null;
      const next = { ...existing, ...(update.$set ?? {}), updatedAt: new Date() };
      docs.set(String(id), next);
      return next;
    },
    async incrementViews(id) {
      const existing = docs.get(String(id));
      if (existing) existing.viewsCount = (existing.viewsCount ?? 0) + 1;
    },
    async deleteByIdAndOwner(id, ownerId) {
      const existing = docs.get(String(id));
      if (!existing || String(existing.ownerId) !== String(ownerId)) return null;
      docs.delete(String(id));
      return existing;
    },
    async findAllByOwnerForCounts(ownerId) {
      return [...docs.values()]
        .filter((d) => String(d.ownerId) === String(ownerId))
        .map((d) => ({ status: d.status, expiresAt: d.expiresAt }));
    },
  };
}

test("Cross-owner Marketplace visibility, draft privacy, strict ownership, search/filter/sort, and lifecycle", async () => {
  const repo = createInMemoryMarketplaceRepo();
  const auditEvents = [];
  const ownerA = {
    _id: new mongoose.Types.ObjectId(),
    role: RoleEnum.OWNER,
    fullName: "Dr. Ahmed Owner A",
    email: "private-a@example.com",
  };
  const ownerB = {
    _id: new mongoose.Types.ObjectId(),
    role: RoleEnum.OWNER,
    fullName: "Dr. Mona Owner B",
    email: "private-b@example.com",
  };

  const deps = {
    repo,
    logActivity: async (evt) => auditEvents.push(evt),
    savePrivateFile: async ({ file, category, subDir, ownerId, uploadedBy }) => {
      assert.ok(file && Buffer.isBuffer(file.buffer), "savePrivateFile must receive `file` with Buffer");
      assert.equal(category, FileCategoryEnum.MARKETPLACE_LISTING_IMAGE);
      assert.equal(subDir, MARKETPLACE_UPLOAD_SUBDIR);
      assert.ok(ownerId && uploadedBy);
      return {
        _id: new mongoose.Types.ObjectId(),
        originalName: file.originalName,
        subDir,
        storedName: `mock-${Date.now()}.png`,
      };
    },
    getSellerProfile: async (u) => ({
      ownerName: u.fullName,
      pharmacyName: String(u._id) === String(ownerA._id) ? "Al-Shifa Pharmacy" : "Al-Noor Pharmacy",
      cityOrGovernorate: String(u._id) === String(ownerA._id) ? "Cairo" : "Alexandria",
      phone: String(u._id) === String(ownerA._id) ? "+201001111111" : "+201002222222",
      whatsapp: "+201009999999",
      currency: "EGP",
      preferredContactMethods: ["phone"],
    }),
  };

  // 1. Owner A creates a published listing with auto-populated seller profile
  const pubA = await createMarketplaceListing(
    {
      title: "Omron Digital Blood Pressure Monitors",
      category: MarketplaceCategoryEnum.MEDICAL_EQUIPMENT,
      description: "10 factory-sealed Omron M3 automatic monitors ready for immediate pickup.",
      productName: "Omron M3",
      brandOrManufacturer: "Omron",
      quantity: 10,
      unitOfMeasurement: "unit",
      priceType: MarketplacePriceTypeEnum.FIXED,
      priceBasis: MarketplacePriceBasisEnum.PER_UNIT,
      priceMinor: 150000,
      condition: MarketplaceConditionEnum.SEALED,
      status: MarketplaceListingStatusEnum.PUBLISHED,
    },
    [{ originalName: "omron.jpg", buffer: Buffer.from("img") }],
    ownerA,
    "127.0.0.1",
    deps,
  );

  assert.equal(pubA.ownerId, String(ownerA._id));
  assert.equal(pubA.sellerInfo.pharmacyName, "Al-Shifa Pharmacy");
  assert.equal(pubA.sellerInfo.phone, "+201001111111");
  assert.equal(pubA.cityOrGovernorate, "Cairo");
  assert.equal(pubA.imageFileIds.length, 1);
  // Private owner email must NEVER leak into serialized listing
  assert.equal(JSON.stringify(pubA).includes("private-a@example.com"), false);

  // 2. Owner A creates a DRAFT listing
  const draftA = await createMarketplaceListing(
    {
      title: "Draft Pharmacy Shelving Units",
      category: MarketplaceCategoryEnum.PHARMACY_FURNITURE,
      description: "Complete wooden shelving set still being inventoried before publishing.",
      priceType: MarketplacePriceTypeEnum.CONTACT_FOR_PRICE,
      priceMinor: null,
      status: MarketplaceListingStatusEnum.DRAFT,
    },
    [],
    ownerA,
    "127.0.0.1",
    deps,
  );
  assert.equal(draftA.effectiveStatus, MarketplaceListingStatusEnum.DRAFT);

  // 3. Owner B creates a cheaper negotiable listing in Alexandria
  const pubB = await createMarketplaceListing(
    {
      title: "Sterile Disposable Syringes 5ml",
      category: MarketplaceCategoryEnum.PHARMACY_SUPPLIES,
      description: "Box of 100 sterile syringes with sealed packaging and long expiry.",
      productName: "Syringe 5ml",
      quantity: 50,
      unitOfMeasurement: "box",
      priceType: MarketplacePriceTypeEnum.NEGOTIABLE,
      priceBasis: MarketplacePriceBasisEnum.PER_UNIT,
      priceMinor: 25000,
      condition: MarketplaceConditionEnum.NEW,
      cityOrGovernorate: "Alexandria",
      status: MarketplaceListingStatusEnum.PUBLISHED,
    },
    [],
    ownerB,
    "127.0.0.1",
    deps,
  );

  // 4. Cross-owner Feed: Owner B sees BOTH published listings (A & B), NEVER Owner A's draft
  const feedForB = await listMarketplaceFeed({ status: "available", sort: "price_asc" }, ownerB, deps);
  assert.equal(feedForB.data.length, 2);
  assert.equal(feedForB.data[0]._id, pubB._id); // 250.00 EGP first
  assert.equal(feedForB.data[1]._id, pubA._id); // 1500.00 EGP second
  assert.equal(feedForB.data[1].isMine, false);
  assert.deepEqual(feedForB.locations, ["Alexandria", "Cairo"]);

  // 5. Filter by category, location, price range, search, and excludeMine
  const filtered = await listMarketplaceFeed(
    {
      search: "Omron",
      category: MarketplaceCategoryEnum.MEDICAL_EQUIPMENT,
      location: "Cairo",
      minPriceMinor: 100000,
      maxPriceMinor: 200000,
      excludeMine: "true",
    },
    ownerB,
    deps,
  );
  assert.equal(filtered.data.length, 1);
  assert.equal(filtered.data[0]._id, pubA._id);

  // 6. Owner B can view Owner A's published listing details, but gets 404 for Owner A's draft
  const detailsForB = await getMarketplaceListingById(pubA._id, ownerB, deps);
  assert.equal(detailsForB.title, pubA.title);
  await assert.rejects(
    () => getMarketplaceListingById(draftA._id, ownerB, deps),
    (err) => err?.cause?.status === 404,
  );

  // 7. Strict ownership enforcement: Owner B CANNOT edit, change status, or delete Owner A's listing
  await assert.rejects(
    () => updateMarketplaceListing(pubA._id, { title: "Hijacked Title" }, [], ownerB, "127.0.0.1", deps),
    (err) => err?.cause?.status === 403,
  );
  await assert.rejects(
    () => updateMarketplaceListingStatus(pubA._id, { status: "sold" }, ownerB, "127.0.0.1", deps),
    (err) => err?.cause?.status === 403,
  );
  await assert.rejects(
    () => deleteMarketplaceListing(pubA._id, ownerB, "127.0.0.1", deps),
    (err) => err?.cause?.status === 403,
  );

  // 8. Expiration enforcement: a published listing whose expiresAt passed is automatically treated as expired
  const expiredDate = new Date(Date.now() - 86_400_000);
  repo.docs.get(pubA._id).expiresAt = expiredDate;
  assert.equal(
    computeEffectiveListingStatus(repo.docs.get(pubA._id)),
    MarketplaceListingStatusEnum.EXPIRED,
  );
  const availableAfterExpiry = await listMarketplaceFeed({ status: "available" }, ownerB, deps);
  assert.equal(availableAfterExpiry.data.some((x) => x._id === pubA._id), false);

  // Reactivating an expired listing without clearing or extending expiresAt MUST fail (400)
  await assert.rejects(
    () => updateMarketplaceListingStatus(pubA._id, { status: "published" }, ownerA, "127.0.0.1", deps),
    (err) => err?.cause?.status === 400,
  );

  // Reactivating with a new future expiry date succeeds and restores availability
  const futureDate = new Date(Date.now() + 7 * 86_400_000);
  const reactivated = await updateMarketplaceListingStatus(
    pubA._id,
    { status: "published", expiresAt: futureDate },
    ownerA,
    "127.0.0.1",
    deps,
  );
  assert.equal(reactivated.effectiveStatus, MarketplaceListingStatusEnum.PUBLISHED);
  assert.equal(reactivated.isAvailable, true);

  // 9. Mark Sold removes listing from default available feed; My Listings counts stay accurate
  await updateMarketplaceListingStatus(pubA._id, { status: "sold" }, ownerA, "127.0.0.1", deps);
  const availableAfterSold = await listMarketplaceFeed({ status: "available" }, ownerB, deps);
  assert.equal(availableAfterSold.data.some((x) => x._id === pubA._id), false);

  const myA = await listMyMarketplaceListings({ status: "all" }, ownerA, deps);
  assert.equal(myA.counts.total, 2);
  assert.equal(myA.counts.sold, 1);
  assert.equal(myA.counts.draft, 1);

  // 10. Pricing validation rejects fixed/negotiable listings without price
  await assert.rejects(
    () =>
      createMarketplaceListing(
        {
          title: "Missing Price Item",
          category: MarketplaceCategoryEnum.OTHER,
          description: "Valid description with more than ten characters.",
          priceType: MarketplacePriceTypeEnum.FIXED,
          priceMinor: null,
        },
        [],
        ownerA,
        "127.0.0.1",
        deps,
      ),
    (err) => err?.cause?.status === 400,
  );

  // 11. Owner A deletes own listing cleanly
  const delRes = await deleteMarketplaceListing(draftA._id, ownerA, "127.0.0.1", deps);
  assert.equal(delRes.deleted, true);
  assert.equal(repo.docs.has(draftA._id), false);
  assert.ok(auditEvents.length >= 4);
});

test("HTTP /marketplace enforces authentication (401), strict Owner-only RBAC (403 for Staff/Branch Admin/Super Admin), and rejects forged ownerId", async () => {
  const ownerId = new mongoose.Types.ObjectId();
  const staffId = new mongoose.Types.ObjectId();
  const branchAdminId = new mongoose.Types.ObjectId();
  const adminId = new mongoose.Types.ObjectId();

  const tokens = {
    owner: "mp-owner-token",
    staff: "mp-staff-token",
    branchAdmin: "mp-badmin-token",
    admin: "mp-admin-token",
  };
  const tokenMap = new Map([
    [hashSessionToken(tokens.owner), { userId: ownerId, role: RoleEnum.OWNER }],
    [hashSessionToken(tokens.staff), { userId: staffId, role: RoleEnum.STAFF }],
    [hashSessionToken(tokens.branchAdmin), { userId: branchAdminId, role: RoleEnum.BRANCH_ADMIN }],
    [hashSessionToken(tokens.admin), { userId: adminId, role: RoleEnum.SUPER_ADMIN }],
  ]);

  const userMap = new Map([
    [
      String(ownerId),
      new UserModel({
        _id: ownerId,
        fullName: "Owner User",
        email: "owner@mp.test",
        passwordHash: "x",
        role: RoleEnum.OWNER,
        ownerId,
        status: UserStatusEnum.ACTIVE,
      }).toObject(),
    ],
    [
      String(staffId),
      new UserModel({
        _id: staffId,
        fullName: "Staff User",
        email: "staff@mp.test",
        passwordHash: "x",
        role: RoleEnum.STAFF,
        ownerId,
        geofenceEnabled: false,
        status: UserStatusEnum.ACTIVE,
      }).toObject(),
    ],
    [
      String(branchAdminId),
      new UserModel({
        _id: branchAdminId,
        fullName: "Branch Admin",
        email: "badmin@mp.test",
        passwordHash: "x",
        role: RoleEnum.BRANCH_ADMIN,
        ownerId,
        geofenceEnabled: false,
        status: UserStatusEnum.ACTIVE,
      }).toObject(),
    ],
    [
      String(adminId),
      new UserModel({
        _id: adminId,
        fullName: "Super Admin",
        email: "admin@mp.test",
        passwordHash: "x",
        role: RoleEnum.SUPER_ADMIN,
        status: UserStatusEnum.ACTIVE,
      }).toObject(),
    ],
  ]);

  const origSessionFindOne = SessionModel.findOne;
  const origSessionUpdateOne = SessionModel.updateOne;
  const origUserFindById = UserModel.findById;
  const origStaffPharmacyFind = StaffPharmacyModel.find;

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 3600_000);

  SessionModel.findOne = (filter) => ({
    lean: async () => {
      const hit = tokenMap.get(filter?.sessionTokenHash);
      if (!hit) return null;
      return {
        _id: new mongoose.Types.ObjectId(),
        userId: hit.userId,
        sessionTokenHash: filter.sessionTokenHash,
        lastActivityAt: now,
        expiresAt,
      };
    },
  });
  SessionModel.updateOne = async () => ({ acknowledged: true });
  StaffPharmacyModel.find = () => ({
    select: () => ({
      lean: async () => [],
    }),
    lean: async () => [],
  });
  UserModel.findById = (id) => ({
    lean: async () => userMap.get(String(id)) ?? null,
    select: () => ({
      lean: async () => userMap.get(String(id)) ?? null,
    }),
  });

  try {
    // 1. Unauthenticated -> 401
    const unauth = await request(app).get("/marketplace/listings");
    assert.equal(unauth.status, 401);

    // 2. Staff, Branch Admin, Super Admin -> 403 Forbidden
    for (const [label, tok] of [
      ["staff", tokens.staff],
      ["branch_admin", tokens.branchAdmin],
      ["super_admin", tokens.admin],
    ]) {
      const feedRes = await request(app)
        .get("/marketplace/listings")
        .set("Authorization", `Bearer ${tok}`);
      assert.equal(feedRes.status, 403, `Expected 403 for ${label} on GET /marketplace/listings`);

      const createRes = await request(app)
        .post("/marketplace/my")
        .set("Authorization", `Bearer ${tok}`)
        .send({ title: "Blocked", category: "other", description: "Should be blocked by RBAC" });
      assert.equal(createRes.status, 403, `Expected 403 for ${label} on POST /marketplace/my`);
    }

    // 3. Owner attempting to inject forged ownerId in body -> 400 strictObject validation rejection
    const forgedRes = await request(app)
      .post("/marketplace/my")
      .set("Authorization", `Bearer ${tokens.owner}`)
      .send({
        ownerId: String(new mongoose.Types.ObjectId()),
        title: "Forged Owner Attempt",
        category: "medicines",
        description: "Attempting to spoof ownership from frontend payload.",
        priceType: "contact_for_price",
      });
    assert.equal(forgedRes.status, 400);

    // 4. Serializer never leaks unexpected keys
    const sanitized = serializeMarketplaceListing({
      _id: new mongoose.Types.ObjectId(),
      ownerId,
      title: "Safe Item",
      category: "other",
      description: "Safe description here",
      priceType: "contact_for_price",
      priceBasis: "total",
      priceMinor: null,
      currency: "EGP",
      condition: "new",
      status: "published",
      sellerInfo: {
        ownerName: "Owner User",
        pharmacyName: "My Pharmacy",
        phone: "+201001112222",
        email: "should-not-leak@example.com",
      },
    });
    assert.equal("email" in sanitized.sellerInfo, false);
  } finally {
    SessionModel.findOne = origSessionFindOne;
    SessionModel.updateOne = origSessionUpdateOne;
    StaffPharmacyModel.find = origStaffPharmacyFind;
    UserModel.findById = origUserFindById;
  }
});

// Minimal valid 1x1 PNG binary (passes real file-type magic-byte inspection)
const VALID_PNG_BUFFER = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf0000000400012734270a0000000049454e44ae426082",
  "hex",
);

test("End-to-end Marketplace image upload: no image, single image, multiple images, edit/replace image, invalid file, storage error, and /files/:id serving", async () => {
  const ownerAId = new mongoose.Types.ObjectId();
  const ownerBId = new mongoose.Types.ObjectId();
  const staffId = new mongoose.Types.ObjectId();

  const tokenA = "mp-upload-owner-a";
  const tokenB = "mp-upload-owner-b";
  const tokenStaff = "mp-upload-staff";
  const tokenMap = new Map([
    [hashSessionToken(tokenA), ownerAId],
    [hashSessionToken(tokenB), ownerBId],
    [hashSessionToken(tokenStaff), staffId],
  ]);

  const userMap = new Map([
    [
      String(ownerAId),
      new UserModel({
        _id: ownerAId,
        fullName: "Dr. Upload Owner A",
        email: "upload-a@mp.test",
        phone: "+201001110001",
        passwordHash: "x",
        role: RoleEnum.OWNER,
        ownerId: ownerAId,
        status: UserStatusEnum.ACTIVE,
      }).toObject(),
    ],
    [
      String(ownerBId),
      new UserModel({
        _id: ownerBId,
        fullName: "Dr. Viewer Owner B",
        email: "upload-b@mp.test",
        phone: "+201001110002",
        passwordHash: "x",
        role: RoleEnum.OWNER,
        ownerId: ownerBId,
        status: UserStatusEnum.ACTIVE,
      }).toObject(),
    ],
    [
      String(staffId),
      new UserModel({
        _id: staffId,
        fullName: "Staff User",
        email: "upload-staff@mp.test",
        passwordHash: "x",
        role: RoleEnum.STAFF,
        ownerId: ownerAId,
        geofenceEnabled: false,
        status: UserStatusEnum.ACTIVE,
      }).toObject(),
    ],
  ]);

  const filesStore = new Map();
  const listingsStore = new Map();
  const createdDiskPaths = [];

  const origSessionFindOne = SessionModel.findOne;
  const origSessionUpdateOne = SessionModel.updateOne;
  const origUserFindById = UserModel.findById;
  const origStaffPharmacyFind = StaffPharmacyModel.find;
  const origSettingFindOne = SettingModel.findOne;
  const origPharmacyFindOne = PharmacyModel.findOne;
  const origFileCreate = FileModel.create;
  const origFileFindById = FileModel.findById;
  const origFileDeleteOne = FileModel.deleteOne;
  const origListingCreate = MarketplaceListingModel.create;
  const origListingFindById = MarketplaceListingModel.findById;
  const origListingFindOneAndUpdate = MarketplaceListingModel.findOneAndUpdate;
  const origListingUpdateOne = MarketplaceListingModel.updateOne;
  const origListingExists = MarketplaceListingModel.exists;
  const origActivityCreate = ActivityLogModel.create;

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 3600_000);

  SessionModel.findOne = (filter) => ({
    lean: async () => {
      const uid = tokenMap.get(filter?.sessionTokenHash);
      if (!uid) return null;
      return {
        _id: new mongoose.Types.ObjectId(),
        userId: uid,
        sessionTokenHash: filter.sessionTokenHash,
        lastActivityAt: now,
        expiresAt,
      };
    },
  });
  SessionModel.updateOne = async () => ({ acknowledged: true });
  StaffPharmacyModel.find = () => ({
    select: () => ({ lean: async () => [] }),
    lean: async () => [],
  });
  UserModel.findById = (id) => ({
    lean: async () => userMap.get(String(id)) ?? null,
    select: () => ({ lean: async () => userMap.get(String(id)) ?? null }),
  });
  SettingModel.findOne = () => ({
    select: () => ({
      lean: async () => ({
        businessName: "Upload Test Pharmacy",
        businessPhone: "+201001110001",
        businessAddress: "Nasr City, Cairo",
        currency: "EGP",
      }),
    }),
  });
  PharmacyModel.findOne = () => ({
    sort: () => ({ select: () => ({ lean: async () => null }) }),
  });
  ActivityLogModel.create = async () => ({ _id: new mongoose.Types.ObjectId() });

  // Back FileModel with in-memory map while REAL savePrivateFile writes real files to disk!
  FileModel.create = async (docs) => {
    const arr = Array.isArray(docs) ? docs : [docs];
    return arr.map((raw) => {
      const id = new mongoose.Types.ObjectId();
      const stored = { _id: id, ...raw };
      filesStore.set(String(id), stored);
      createdDiskPaths.push(resolvePrivateFilePath(stored));
      return { toObject: () => stored };
    });
  };
  FileModel.findById = (id) => ({
    lean: async () => filesStore.get(String(id)) ?? null,
  });
  FileModel.deleteOne = async (filter) => {
    filesStore.delete(String(filter._id));
    return { deletedCount: 1 };
  };

  MarketplaceListingModel.create = async (raw) => {
    const id = new mongoose.Types.ObjectId();
    const doc = {
      _id: id,
      viewsCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...raw,
    };
    listingsStore.set(String(id), doc);
    return { toObject: () => doc };
  };
  MarketplaceListingModel.findById = (id) => ({
    lean: async () => listingsStore.get(String(id)) ?? null,
  });
  MarketplaceListingModel.findOneAndUpdate = (filter, update) => ({
    lean: async () => {
      const existing = listingsStore.get(String(filter._id));
      if (!existing || String(existing.ownerId) !== String(filter.ownerId)) {
        return null;
      }
      const next = { ...existing, ...(update.$set ?? {}), updatedAt: new Date() };
      listingsStore.set(String(filter._id), next);
      return next;
    },
  });
  MarketplaceListingModel.updateOne = async () => ({ acknowledged: true });
  MarketplaceListingModel.exists = async (filter) => {
    for (const listing of listingsStore.values()) {
      const hasImg = (listing.imageFileIds ?? []).some(
        (fid) => String(fid) === String(filter.imageFileIds),
      );
      if (!hasImg) continue;
      if (filter.$or) {
        const allowed =
          String(listing.ownerId) === String(filter.$or[0].ownerId) ||
          listing.status !== "draft";
        if (allowed) return { _id: listing._id };
      } else {
        return { _id: listing._id };
      }
    }
    return null;
  };

  try {
    // 1. Defensive savePrivateFile validation: missing subDir or file throws clean 400 (NEVER undefined.replace TypeError)
    await assert.rejects(
      () =>
        savePrivateFile({
          file: { buffer: VALID_PNG_BUFFER, ext: "png", originalName: "a.png", mimeType: "image/png", size: VALID_PNG_BUFFER.length, checksumSha256: "x" },
          category: FileCategoryEnum.MARKETPLACE_LISTING_IMAGE,
          ownerId: ownerAId,
          uploadedBy: ownerAId,
        }),
      (err) => err?.cause?.status === 400,
    );
    await assert.rejects(
      () =>
        savePrivateFile({
          category: FileCategoryEnum.MARKETPLACE_LISTING_IMAGE,
          subDir: MARKETPLACE_UPLOAD_SUBDIR,
          ownerId: ownerAId,
          uploadedBy: ownerAId,
        }),
      (err) => err?.cause?.status === 400,
    );

    // 2. Create listing WITHOUT an image
    const noImgRes = await request(app)
      .post("/marketplace/my")
      .set("Authorization", `Bearer ${tokenA}`)
      .field("title", "No Image Listing")
      .field("category", "medicines")
      .field("description", "Listing created cleanly without attaching any image.")
      .field("priceType", "fixed")
      .field("priceMinor", "50000");
    assert.equal(noImgRes.status, 201);
    assert.deepEqual(noImgRes.body.data.imageFileIds, []);

    // 3. Create listing WITH ONE valid PNG image (runs REAL multiFileUploadMiddleware + REAL savePrivateFile!)
    const oneImgRes = await request(app)
      .post("/marketplace/my")
      .set("Authorization", `Bearer ${tokenA}`)
      .field("title", "Single Image Blood Pressure Monitor")
      .field("category", "medical_equipment")
      .field("description", "Brand new sealed blood pressure monitor with invoice.")
      .field("priceType", "fixed")
      .field("priceMinor", "120000")
      .attach("images", VALID_PNG_BUFFER, {
        filename: "monitor.png",
        contentType: "image/png",
      });
    assert.equal(oneImgRes.status, 201);
    assert.equal(oneImgRes.body.data.imageFileIds.length, 1);
    const singleFileId = oneImgRes.body.data.imageFileIds[0];
    const singleListingId = oneImgRes.body.data._id;
    const savedFileDoc = filesStore.get(singleFileId);
    assert.ok(savedFileDoc);
    assert.equal(savedFileDoc.subDir, MARKETPLACE_UPLOAD_SUBDIR);
    assert.equal(existsSync(resolvePrivateFilePath(savedFileDoc)), true);

    // Confirm image loads via GET /files/:id for BOTH Owner A and cross-tenant Owner B, and is 403 for Staff
    const fetchImgOwnerA = await request(app)
      .get(`/files/${singleFileId}`)
      .set("Authorization", `Bearer ${tokenA}`);
    assert.equal(fetchImgOwnerA.status, 200);
    assert.equal(fetchImgOwnerA.headers["content-type"], "image/png");

    const fetchImgOwnerB = await request(app)
      .get(`/files/${singleFileId}`)
      .set("Authorization", `Bearer ${tokenB}`);
    assert.equal(fetchImgOwnerB.status, 200);
    assert.equal(fetchImgOwnerB.headers["content-type"], "image/png");

    const fetchImgStaff = await request(app)
      .get(`/files/${singleFileId}`)
      .set("Authorization", `Bearer ${tokenStaff}`);
    assert.equal(fetchImgStaff.status, 403);

    // 4. Create listing WITH MULTIPLE images (3 PNGs)
    const multiImgRes = await request(app)
      .post("/marketplace/my")
      .set("Authorization", `Bearer ${tokenA}`)
      .field("title", "Multi Image Pharmacy Shelving")
      .field("category", "pharmacy_furniture")
      .field("description", "Three angles of modern modular pharmacy shelving units.")
      .field("priceType", "negotiable")
      .field("priceMinor", "500000")
      .attach("images", VALID_PNG_BUFFER, { filename: "pic1.png", contentType: "image/png" })
      .attach("images", VALID_PNG_BUFFER, { filename: "pic2.png", contentType: "image/png" })
      .attach("images", VALID_PNG_BUFFER, { filename: "pic3.png", contentType: "image/png" });
    assert.equal(multiImgRes.status, 201);
    assert.equal(multiImgRes.body.data.imageFileIds.length, 3);
    // Refresh listing and confirm all 3 image IDs persist
    const refreshedMulti = await request(app)
      .get(`/marketplace/listings/${multiImgRes.body.data._id}`)
      .set("Authorization", `Bearer ${tokenB}`);
    assert.equal(refreshedMulti.status, 200);
    assert.equal(refreshedMulti.body.data.imageFileIds.length, 3);

    // 5. Edit listing and REPLACE its existing image
    const editRes = await request(app)
      .patch(`/marketplace/my/${singleListingId}`)
      .set("Authorization", `Bearer ${tokenA}`)
      .field("title", "Updated Blood Pressure Monitor")
      .field("keepImageFileIds", "[]")
      .attach("images", VALID_PNG_BUFFER, {
        filename: "monitor-v2.png",
        contentType: "image/png",
      });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.body.data.imageFileIds.length, 1);
    const replacementFileId = editRes.body.data.imageFileIds[0];
    assert.notEqual(replacementFileId, singleFileId);

    // Refresh edited listing & verify replacement image loads cleanly
    const refreshedEdited = await request(app)
      .get(`/marketplace/listings/${singleListingId}`)
      .set("Authorization", `Bearer ${tokenB}`);
    assert.equal(refreshedEdited.status, 200);
    assert.deepEqual(refreshedEdited.body.data.imageFileIds, [replacementFileId]);
    const fetchReplacedImg = await request(app)
      .get(`/files/${replacementFileId}`)
      .set("Authorization", `Bearer ${tokenB}`);
    assert.equal(fetchReplacedImg.status, 200);
    assert.equal(fetchReplacedImg.headers["content-type"], "image/png");

    // 6. Upload an INVALID file (plain text masquerading as .png -> magic bytes rejected with 400)
    const countBeforeInvalid = listingsStore.size;
    const invalidFileRes = await request(app)
      .post("/marketplace/my")
      .set("Authorization", `Bearer ${tokenA}`)
      .field("title", "Invalid File Upload Attempt")
      .field("category", "other")
      .field("description", "Attempting to upload a non-image spoofed text file.")
      .field("priceType", "contact_for_price")
      .attach("images", Buffer.from("THIS IS NOT A REAL PNG IMAGE"), {
        filename: "fake.png",
        contentType: "image/png",
      });
    assert.equal(invalidFileRes.status, 400);
    assert.equal(listingsStore.size, countBeforeInvalid);

    // 7. Storage provider failure midway through multi-image upload rolls back saved image & does NOT create listing
    const repo = createInMemoryMarketplaceRepo();
    const cleanedUpIds = [];
    let callCount = 0;
    await assert.rejects(
      () =>
        createMarketplaceListing(
          {
            title: "Should Not Save On Storage Error",
            category: MarketplaceCategoryEnum.OTHER,
            description: "Storage fails on the second image upload.",
            priceType: MarketplacePriceTypeEnum.CONTACT_FOR_PRICE,
            priceMinor: null,
          },
          [
            { originalName: "ok.png", ext: "png", mimeType: "image/png", size: 10, checksumSha256: "1", buffer: VALID_PNG_BUFFER },
            { originalName: "fail.png", ext: "png", mimeType: "image/png", size: 10, checksumSha256: "2", buffer: VALID_PNG_BUFFER },
          ],
          { _id: ownerAId, role: RoleEnum.OWNER, fullName: "Dr. A" },
          "127.0.0.1",
          {
            repo,
            logActivity: async () => {},
            getSellerProfile: async () => ({
              ownerName: "Dr. A",
              pharmacyName: "Ph A",
              cityOrGovernorate: "Cairo",
              phone: "+201001112222",
              whatsapp: "",
              currency: "EGP",
              preferredContactMethods: ["phone"],
            }),
            savePrivateFile: async () => {
              callCount += 1;
              if (callCount === 1) {
                return { _id: new mongoose.Types.ObjectId(), subDir: MARKETPLACE_UPLOAD_SUBDIR, storedName: "temp.png" };
              }
              throw new Error("Simulated storage outage");
            },
            unlinkImpl: async () => {},
            fileModel: {
              deleteOne: async ({ _id }) => {
                cleanedUpIds.push(String(_id));
              },
            },
          },
        ),
      /Simulated storage outage/,
    );
    assert.equal(repo.docs.size, 0, "Listing must NOT be saved when image upload fails");
    assert.equal(cleanedUpIds.length, 1, "Previously uploaded image must be rolled back on partial failure");

    // 8. Storage returning malformed response (missing _id) fails cleanly & does NOT save broken reference
    await assert.rejects(
      () =>
        createMarketplaceListing(
          {
            title: "Malformed Upload Response Test",
            category: MarketplaceCategoryEnum.OTHER,
            description: "Storage returns invalid response without file ID.",
            priceType: MarketplacePriceTypeEnum.CONTACT_FOR_PRICE,
            priceMinor: null,
          },
          [
            { originalName: "ok.png", ext: "png", mimeType: "image/png", size: 10, checksumSha256: "1", buffer: VALID_PNG_BUFFER },
          ],
          { _id: ownerAId, role: RoleEnum.OWNER, fullName: "Dr. A" },
          "127.0.0.1",
          {
            repo,
            logActivity: async () => {},
            getSellerProfile: async () => ({
              ownerName: "Dr. A",
              pharmacyName: "Ph A",
              cityOrGovernorate: "Cairo",
              phone: "+201001112222",
              whatsapp: "",
              currency: "EGP",
              preferredContactMethods: ["phone"],
            }),
            savePrivateFile: async () => ({}),
          },
        ),
      (err) => err?.cause?.status === 400,
    );
    assert.equal(repo.docs.size, 0);
  } finally {
    SessionModel.findOne = origSessionFindOne;
    SessionModel.updateOne = origSessionUpdateOne;
    UserModel.findById = origUserFindById;
    StaffPharmacyModel.find = origStaffPharmacyFind;
    SettingModel.findOne = origSettingFindOne;
    PharmacyModel.findOne = origPharmacyFindOne;
    FileModel.create = origFileCreate;
    FileModel.findById = origFileFindById;
    FileModel.deleteOne = origFileDeleteOne;
    MarketplaceListingModel.create = origListingCreate;
    MarketplaceListingModel.findById = origListingFindById;
    MarketplaceListingModel.findOneAndUpdate = origListingFindOneAndUpdate;
    MarketplaceListingModel.updateOne = origListingUpdateOne;
    MarketplaceListingModel.exists = origListingExists;
    ActivityLogModel.create = origActivityCreate;

    for (const p of createdDiskPaths) {
      await unlink(p).catch(() => {});
    }
  }
});
