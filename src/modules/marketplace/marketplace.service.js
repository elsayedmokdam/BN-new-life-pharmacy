import { unlink } from "node:fs/promises";
import {
  ActivityActionEnum,
  BranchStatusEnum,
  FileCategoryEnum,
  MarketplaceContactMethodEnum,
  MarketplaceListingStatusEnum,
  MarketplacePriceTypeEnum,
  RoleEnum,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import {
  buildMeta,
  escapeRegex,
  parsePagination,
  toObjectId,
} from "../../common/utils/index.js";
import { CURRENCY } from "../../config.js";
import {
  FileModel,
  PharmacyModel,
  SettingModel,
  UserModel,
} from "../../DB/models/index.js";
import {
  resolvePrivateFilePath,
  savePrivateFile,
} from "../../middleware/uploadFiles.middleware.js";
import { marketplaceRepository as defaultRepo } from "./marketplace.repository.js";

export const MAX_MARKETPLACE_IMAGES = 5;
export const MARKETPLACE_UPLOAD_SUBDIR = "marketplace_listings";

const VALID_OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;

const cleanupSavedMarketplaceFiles = async (savedDocs, deps = {}) => {
  const fileModel = deps.fileModel ?? FileModel;
  const unlinkFile = deps.unlinkImpl ?? unlink;
  for (const saved of savedDocs) {
    if (!saved) continue;
    if (saved.subDir && saved.storedName) {
      try {
        await unlinkFile(resolvePrivateFilePath(saved));
      } catch {
        /* ignore missing disk file during rollback */
      }
    }
    if (saved._id && typeof fileModel?.deleteOne === "function") {
      try {
        await fileModel.deleteOne({ _id: saved._id });
      } catch {
        /* ignore cleanup error */
      }
    }
  }
};

const persistMarketplaceImages = async ({ files, ownerId, saveFile, deps }) => {
  const savedDocs = [];
  try {
    for (const file of files) {
      const saved = await saveFile({
        file,
        category: FileCategoryEnum.MARKETPLACE_LISTING_IMAGE,
        subDir: MARKETPLACE_UPLOAD_SUBDIR,
        ownerId,
        uploadedBy: ownerId,
      });
      if (!saved || !saved._id || !VALID_OBJECT_ID_RE.test(String(saved._id))) {
        throw BadRequestException({
          message: "Image upload failed to return a valid file reference",
        });
      }
      savedDocs.push(saved);
    }
    return savedDocs;
  } catch (err) {
    await cleanupSavedMarketplaceFiles(savedDocs, deps);
    throw err;
  }
};

const assertOwnerActor = (user) => {
  if (!user || user.role !== RoleEnum.OWNER) {
    throw ForbiddenException({
      message: "Pharmacy Owners Marketplace is accessible to pharmacy owners only",
    });
  }
};

/**
 * Computes effective listing status without mutating stored data:
 * A `published` listing whose `expiresAt` is in the past is treated as `expired`
 * and must NEVER appear as an available offer until explicitly reactivated.
 */
export const computeEffectiveListingStatus = (listing, now = new Date()) => {
  if (!listing) return MarketplaceListingStatusEnum.UNAVAILABLE;
  if (
    listing.status === MarketplaceListingStatusEnum.PUBLISHED &&
    listing.expiresAt &&
    new Date(listing.expiresAt).getTime() <= now.getTime()
  ) {
    return MarketplaceListingStatusEnum.EXPIRED;
  }
  return listing.status;
};

/**
 * Safe public serializer for cross-owner Marketplace listings.
 * Explicitly whitelists fields so private owner account data (email, auth/session
 * state, tax IDs, internal notes) can NEVER leak to other pharmacy owners.
 */
export const serializeMarketplaceListing = (
  listing,
  viewerOwnerId = null,
  now = new Date(),
) => {
  const effectiveStatus = computeEffectiveListingStatus(listing, now);
  const isOwner =
    viewerOwnerId != null && String(listing.ownerId) === String(viewerOwnerId);
  const seller = listing.sellerInfo ?? {};

  return {
    _id: String(listing._id),
    ownerId: String(listing.ownerId),
    isMine: isOwner,
    title: listing.title,
    category: listing.category,
    description: listing.description,
    productName: listing.productName ?? "",
    brandOrManufacturer: listing.brandOrManufacturer ?? "",
    quantity: listing.quantity ?? null,
    unitOfMeasurement: listing.unitOfMeasurement ?? "",
    priceType: listing.priceType,
    priceBasis: listing.priceBasis,
    priceMinor: listing.priceMinor ?? null,
    currency: listing.currency || CURRENCY,
    expiresAt: listing.expiresAt ? new Date(listing.expiresAt).toISOString() : null,
    condition: listing.condition,
    cityOrGovernorate: listing.cityOrGovernorate ?? seller.cityOrGovernorate ?? "",
    imageFileIds: (listing.imageFileIds ?? [])
      .map((id) => (id != null ? String(id).trim() : ""))
      .filter((id) => VALID_OBJECT_ID_RE.test(id)),
    sellerInfo: {
      ownerName: seller.ownerName ?? "",
      pharmacyName: seller.pharmacyName ?? "",
      cityOrGovernorate: seller.cityOrGovernorate ?? listing.cityOrGovernorate ?? "",
      phone: seller.phone ?? "",
      whatsapp: seller.whatsapp ?? "",
      additionalContact: seller.additionalContact ?? "",
      preferredContactMethods: Array.isArray(seller.preferredContactMethods)
        ? seller.preferredContactMethods
        : [MarketplaceContactMethodEnum.PHONE],
    },
    status: listing.status,
    effectiveStatus,
    isAvailable: effectiveStatus === MarketplaceListingStatusEnum.PUBLISHED,
    publishedAt: listing.publishedAt
      ? new Date(listing.publishedAt).toISOString()
      : null,
    soldAt: listing.soldAt ? new Date(listing.soldAt).toISOString() : null,
    viewsCount: listing.viewsCount ?? 0,
    createdAt: listing.createdAt
      ? new Date(listing.createdAt).toISOString()
      : null,
    updatedAt: listing.updatedAt
      ? new Date(listing.updatedAt).toISOString()
      : null,
  };
};

/**
 * Extracts a concise city/governorate fallback from a full street address if no
 * explicit city was supplied. Never exposes raw private notes or tax numbers.
 */
const extractCityHint = (address) => {
  const clean = String(address ?? "").trim();
  if (!clean) return "";
  const parts = clean
    .split(/[،,\-–]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return "";
  return parts[parts.length - 1].slice(0, 120);
};

/**
 * Resolves the authenticated Pharmacy Owner's default public seller info from
 * UserModel, tenant SettingModel, and primary active PharmacyModel branch.
 */
export const getOwnerMarketplaceSellerProfile = async (
  user,
  deps = {},
) => {
  assertOwnerActor(user);
  const userModel = deps.userModel ?? UserModel;
  const settingModel = deps.settingModel ?? SettingModel;
  const pharmacyModel = deps.pharmacyModel ?? PharmacyModel;

  const ownerId = toObjectId(user._id);
  const [ownerDoc, tenantSetting, primaryBranch] = await Promise.all([
    userModel.findById(ownerId).select("fullName phone").lean(),
    settingModel
      .findOne({ scope: "tenant", ownerId })
      .select(
        "businessName commercialName businessPhone alternativePhone businessAddress socialLinks currency",
      )
      .lean(),
    pharmacyModel
      .findOne({ ownerId, status: BranchStatusEnum.ACTIVE })
      .sort({ createdAt: 1 })
      .select("name address phone")
      .lean(),
  ]);

  const ownerName =
    String(ownerDoc?.fullName ?? user.fullName ?? "").trim() || "Pharmacy Owner";
  const pharmacyName =
    String(
      tenantSetting?.commercialName ||
        tenantSetting?.businessName ||
        primaryBranch?.name ||
        ownerName,
    ).trim();
  const phone = String(
    tenantSetting?.businessPhone ||
      ownerDoc?.phone ||
      primaryBranch?.phone ||
      tenantSetting?.alternativePhone ||
      "",
  ).trim();
  const whatsapp = String(tenantSetting?.socialLinks?.whatsapp || "").trim();
  const cityOrGovernorate = extractCityHint(
    tenantSetting?.businessAddress || primaryBranch?.address || "",
  );
  const currency = String(tenantSetting?.currency || CURRENCY).trim().toUpperCase();

  const preferredContactMethods = [];
  if (phone) preferredContactMethods.push(MarketplaceContactMethodEnum.PHONE);
  if (whatsapp) preferredContactMethods.push(MarketplaceContactMethodEnum.WHATSAPP);
  if (!preferredContactMethods.length) {
    preferredContactMethods.push(MarketplaceContactMethodEnum.PHONE);
  }

  return {
    ownerName,
    pharmacyName,
    cityOrGovernorate,
    phone,
    whatsapp,
    currency,
    preferredContactMethods,
  };
};

const validatePricingConsistency = ({ priceType, priceMinor }) => {
  if (priceType === MarketplacePriceTypeEnum.CONTACT_FOR_PRICE) {
    return null;
  }
  if (
    priceMinor === null ||
    priceMinor === undefined ||
    !Number.isInteger(priceMinor) ||
    priceMinor < 0
  ) {
    throw BadRequestException({
      message: "Price is required for Fixed Price and Negotiable listings",
    });
  }
  return priceMinor;
};

const resolvePreferredContactMethods = ({ requested, phone, whatsapp, additionalContact }) => {
  const cleaned = Array.isArray(requested) ? [...new Set(requested)] : [];
  if (cleaned.length > 0) return cleaned;
  const fallback = [];
  if (phone) fallback.push(MarketplaceContactMethodEnum.PHONE);
  if (whatsapp) fallback.push(MarketplaceContactMethodEnum.WHATSAPP);
  if (!fallback.length && additionalContact) {
    fallback.push(MarketplaceContactMethodEnum.OTHER);
  }
  return fallback.length ? fallback : [MarketplaceContactMethodEnum.PHONE];
};

const buildSortSpec = (sortKey) => {
  switch (sortKey) {
    case "oldest":
      return { publishedAt: 1, createdAt: 1 };
    case "price_asc":
      return { priceMinor: 1, publishedAt: -1, createdAt: -1 };
    case "price_desc":
      return { priceMinor: -1, publishedAt: -1, createdAt: -1 };
    case "newest":
    default:
      return { publishedAt: -1, createdAt: -1 };
  }
};

/* ========================================================================== *
 *  MARKETPLACE FEED (CROSS-OWNER READ)                                       *
 * ========================================================================== */

export const listMarketplaceFeed = async (query, user, deps = {}) => {
  assertOwnerActor(user);
  const repo = deps.repo ?? defaultRepo;
  const now = deps.now ?? new Date();
  const { page, limit, skip } = parsePagination(query);

  const andClauses = [];

  // Drafts are NEVER visible in the cross-owner Marketplace feed
  const requestedStatus = query.status || "available";
  if (
    requestedStatus === "available" ||
    requestedStatus === MarketplaceListingStatusEnum.PUBLISHED
  ) {
    andClauses.push({
      status: MarketplaceListingStatusEnum.PUBLISHED,
      $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
    });
  } else if (requestedStatus === MarketplaceListingStatusEnum.EXPIRED) {
    andClauses.push({
      $or: [
        { status: MarketplaceListingStatusEnum.EXPIRED },
        {
          status: MarketplaceListingStatusEnum.PUBLISHED,
          expiresAt: { $ne: null, $lte: now },
        },
      ],
    });
  } else if (requestedStatus === "all") {
    andClauses.push({
      status: { $ne: MarketplaceListingStatusEnum.DRAFT },
    });
  } else {
    andClauses.push({ status: requestedStatus });
  }

  if (query.excludeMine === "true") {
    andClauses.push({ ownerId: { $ne: toObjectId(user._id) } });
  }

  if (query.category) {
    andClauses.push({ category: query.category });
  }

  if (query.priceType) {
    andClauses.push({ priceType: query.priceType });
  }

  if (query.condition) {
    andClauses.push({ condition: query.condition });
  }

  if (query.location && String(query.location).trim()) {
    const locRx = new RegExp(escapeRegex(String(query.location).trim()), "i");
    andClauses.push({
      $or: [
        { cityOrGovernorate: locRx },
        { "sellerInfo.cityOrGovernorate": locRx },
      ],
    });
  }

  if (query.minPriceMinor !== undefined || query.maxPriceMinor !== undefined) {
    if (
      query.minPriceMinor !== undefined &&
      query.maxPriceMinor !== undefined &&
      query.minPriceMinor > query.maxPriceMinor
    ) {
      throw BadRequestException({
        message: "Minimum price cannot exceed maximum price",
      });
    }
    const priceRange = { $ne: null };
    if (query.minPriceMinor !== undefined) priceRange.$gte = query.minPriceMinor;
    if (query.maxPriceMinor !== undefined) priceRange.$lte = query.maxPriceMinor;
    andClauses.push({ priceMinor: priceRange });
  }

  if (query.search && String(query.search).trim()) {
    const rx = new RegExp(escapeRegex(String(query.search).trim()), "i");
    andClauses.push({
      $or: [
        { title: rx },
        { productName: rx },
        { brandOrManufacturer: rx },
        { description: rx },
        { "sellerInfo.pharmacyName": rx },
      ],
    });
  }

  const filter = andClauses.length === 1 ? andClauses[0] : { $and: andClauses };
  const sort = buildSortSpec(query.sort);

  // When sorting by price, ensure listings with numeric prices come cleanly in order
  if (query.sort === "price_asc" || query.sort === "price_desc") {
    andClauses.push({ priceMinor: { $ne: null } });
  }
  const finalFilter =
    andClauses.length === 1 ? andClauses[0] : { $and: andClauses };
  void filter;

  const [rows, total, rawLocations] = await Promise.all([
    repo.findPaged({ filter: finalFilter, sort, skip, limit }),
    repo.count(finalFilter),
    repo.distinctLocations({
      status: { $ne: MarketplaceListingStatusEnum.DRAFT },
      cityOrGovernorate: { $nin: ["", null] },
    }),
  ]);

  const locations = [
    ...new Set((rawLocations ?? []).map((x) => String(x).trim()).filter(Boolean)),
  ].sort((a, b) => a.localeCompare(b));

  return {
    count: rows.length,
    data: rows.map((row) => serializeMarketplaceListing(row, user._id, now)),
    locations,
    meta: buildMeta({ page, limit, total }),
  };
};

export const getMarketplaceListingById = async (id, user, deps = {}) => {
  assertOwnerActor(user);
  const repo = deps.repo ?? defaultRepo;
  const now = deps.now ?? new Date();

  const listing = await repo.findById(toObjectId(id));
  if (!listing) {
    throw NotFoundException({ message: "Marketplace listing not found" });
  }

  const isOwner = String(listing.ownerId) === String(user._id);
  // Draft listings are strictly private to their creator
  if (listing.status === MarketplaceListingStatusEnum.DRAFT && !isOwner) {
    throw NotFoundException({ message: "Marketplace listing not found" });
  }

  if (!isOwner) {
    // Non-blocking lightweight view counter for future analytics
    Promise.resolve(repo.incrementViews(listing._id)).catch(() => {});
  }

  return serializeMarketplaceListing(listing, user._id, now);
};

/* ========================================================================== *
 *  MY LISTINGS (AUTHENTICATED OWNER MANAGEMENT)                              *
 * ========================================================================== */

export const listMyMarketplaceListings = async (query, user, deps = {}) => {
  assertOwnerActor(user);
  const repo = deps.repo ?? defaultRepo;
  const now = deps.now ?? new Date();
  const { page, limit, skip } = parsePagination(query);
  const ownerId = toObjectId(user._id);

  const andClauses = [{ ownerId }];

  if (query.category) {
    andClauses.push({ category: query.category });
  }

  const requestedStatus = query.status || "all";
  if (requestedStatus === MarketplaceListingStatusEnum.PUBLISHED) {
    andClauses.push({
      status: MarketplaceListingStatusEnum.PUBLISHED,
      $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
    });
  } else if (requestedStatus === MarketplaceListingStatusEnum.EXPIRED) {
    andClauses.push({
      $or: [
        { status: MarketplaceListingStatusEnum.EXPIRED },
        {
          status: MarketplaceListingStatusEnum.PUBLISHED,
          expiresAt: { $ne: null, $lte: now },
        },
      ],
    });
  } else if (requestedStatus !== "all") {
    andClauses.push({ status: requestedStatus });
  }

  if (query.search && String(query.search).trim()) {
    const rx = new RegExp(escapeRegex(String(query.search).trim()), "i");
    andClauses.push({
      $or: [
        { title: rx },
        { productName: rx },
        { brandOrManufacturer: rx },
        { description: rx },
      ],
    });
  }

  const filter = andClauses.length === 1 ? andClauses[0] : { $and: andClauses };
  const sort = buildSortSpec(query.sort);

  const [rows, total, allOwnerStatuses] = await Promise.all([
    repo.findPaged({ filter, sort, skip, limit }),
    repo.count(filter),
    repo.findAllByOwnerForCounts(ownerId),
  ]);

  const counts = {
    total: allOwnerStatuses.length,
    published: 0,
    draft: 0,
    sold: 0,
    unavailable: 0,
    expired: 0,
  };
  for (const item of allOwnerStatuses) {
    const eff = computeEffectiveListingStatus(item, now);
    if (eff in counts) counts[eff] += 1;
  }

  return {
    count: rows.length,
    data: rows.map((row) => serializeMarketplaceListing(row, user._id, now)),
    counts,
    meta: buildMeta({ page, limit, total }),
  };
};

export const createMarketplaceListing = async (
  body,
  uploadedFiles,
  user,
  ip,
  deps = {},
) => {
  assertOwnerActor(user);
  const repo = deps.repo ?? defaultRepo;
  const saveFile = deps.savePrivateFile ?? savePrivateFile;
  const audit = deps.logActivity ?? logActivity;
  const now = deps.now ?? new Date();
  const ownerId = toObjectId(user._id);

  const sellerDefaults = await (deps.getSellerProfile
    ? deps.getSellerProfile(user)
    : getOwnerMarketplaceSellerProfile(user, deps));

  const priceType = body.priceType ?? MarketplacePriceTypeEnum.FIXED;
  const validatedPriceMinor = validatePricingConsistency({
    priceType,
    priceMinor: body.priceMinor,
  });

  if (
    body.status === MarketplaceListingStatusEnum.PUBLISHED &&
    body.expiresAt &&
    new Date(body.expiresAt).getTime() <= now.getTime()
  ) {
    throw BadRequestException({
      message: "Expiration date must be in the future when publishing a listing",
    });
  }

  const phone =
    body.sellerPhone !== undefined && String(body.sellerPhone).trim() !== ""
      ? String(body.sellerPhone).trim()
      : sellerDefaults.phone;
  const whatsapp =
    body.sellerWhatsapp !== undefined
      ? String(body.sellerWhatsapp).trim()
      : sellerDefaults.whatsapp;
  const additionalContact = String(body.additionalContact ?? "").trim();

  if (!phone && !whatsapp && !additionalContact) {
    throw BadRequestException({
      message:
        "Please provide at least one contact method (phone number or additional contact details)",
    });
  }

  const cityOrGovernorate =
    String(body.cityOrGovernorate ?? "").trim() ||
    sellerDefaults.cityOrGovernorate;

  const preferredContactMethods = resolvePreferredContactMethods({
    requested: body.preferredContactMethods,
    phone,
    whatsapp,
    additionalContact,
  });

  const filesToSave = Array.isArray(uploadedFiles) ? uploadedFiles : [];
  if (filesToSave.length > MAX_MARKETPLACE_IMAGES) {
    throw BadRequestException({
      message: `At most ${MAX_MARKETPLACE_IMAGES} images or attachments are allowed`,
    });
  }

  const savedImageDocs = await persistMarketplaceImages({
    files: filesToSave,
    ownerId,
    saveFile,
    deps,
  });
  const imageFileIds = savedImageDocs.map((doc) => doc._id);

  const initialStatus =
    body.status === MarketplaceListingStatusEnum.DRAFT
      ? MarketplaceListingStatusEnum.DRAFT
      : MarketplaceListingStatusEnum.PUBLISHED;

  let created;
  try {
    created = await repo.create({
      ownerId,
      title: body.title.trim(),
      category: body.category,
      description: body.description.trim(),
      productName: String(body.productName ?? "").trim(),
      brandOrManufacturer: String(body.brandOrManufacturer ?? "").trim(),
      quantity: body.quantity ?? null,
      unitOfMeasurement: String(body.unitOfMeasurement ?? "").trim(),
      priceType,
      priceBasis: body.priceBasis ?? "per_unit",
      priceMinor: validatedPriceMinor,
      currency: String(body.currency || sellerDefaults.currency || CURRENCY)
        .trim()
        .toUpperCase(),
      expiresAt: body.expiresAt ?? null,
      condition: body.condition ?? "not_applicable",
      cityOrGovernorate,
      imageFileIds,
      sellerInfo: {
        ownerName: sellerDefaults.ownerName,
        pharmacyName: sellerDefaults.pharmacyName,
        cityOrGovernorate,
        phone,
        whatsapp,
        additionalContact,
        preferredContactMethods,
      },
      status: initialStatus,
      publishedAt:
        initialStatus === MarketplaceListingStatusEnum.PUBLISHED ? now : null,
      statusChangedAt: now,
    });
  } catch (err) {
    await cleanupSavedMarketplaceFiles(savedImageDocs, deps);
    throw err;
  }

  const plain = created?.toObject ? created.toObject() : created;

  await audit({
    userId: ownerId,
    ownerId,
    action: ActivityActionEnum.MARKETPLACE_LISTING_CREATED,
    entityType: "marketplace_listing",
    entityId: plain._id,
    newValues: {
      title: plain.title,
      category: plain.category,
      status: plain.status,
      priceType: plain.priceType,
      priceMinor: plain.priceMinor,
    },
    ip,
  });

  return serializeMarketplaceListing(plain, ownerId, now);
};

export const updateMarketplaceListing = async (
  id,
  body,
  uploadedFiles,
  user,
  ip,
  deps = {},
) => {
  assertOwnerActor(user);
  const repo = deps.repo ?? defaultRepo;
  const saveFile = deps.savePrivateFile ?? savePrivateFile;
  const audit = deps.logActivity ?? logActivity;
  const now = deps.now ?? new Date();
  const ownerId = toObjectId(user._id);
  const listingId = toObjectId(id);

  const existing = await repo.findById(listingId);
  if (!existing) {
    throw NotFoundException({ message: "Marketplace listing not found" });
  }
  if (String(existing.ownerId) !== String(ownerId)) {
    throw ForbiddenException({
      message: "You can only edit your own marketplace listings",
    });
  }

  const nextPriceType = body.priceType ?? existing.priceType;
  const rawNextPrice =
    body.priceMinor !== undefined ? body.priceMinor : existing.priceMinor;
  const validatedPriceMinor = validatePricingConsistency({
    priceType: nextPriceType,
    priceMinor: rawNextPrice,
  });

  const existingImageIds = (existing.imageFileIds ?? []).map((x) => String(x));
  const keptImageIds =
    body.keepImageFileIds !== undefined
      ? body.keepImageFileIds.filter((x) => existingImageIds.includes(String(x)))
      : existingImageIds;

  const filesToSave = Array.isArray(uploadedFiles) ? uploadedFiles : [];
  if (keptImageIds.length + filesToSave.length > MAX_MARKETPLACE_IMAGES) {
    throw BadRequestException({
      message: `At most ${MAX_MARKETPLACE_IMAGES} images or attachments are allowed`,
    });
  }

  const savedNewImageDocs = await persistMarketplaceImages({
    files: filesToSave,
    ownerId,
    saveFile,
    deps,
  });
  const newImageIds = savedNewImageDocs.map((doc) => doc._id);

  const finalImageIds = [
    ...keptImageIds.map((x) => toObjectId(x)),
    ...newImageIds,
  ];

  const prevSeller = existing.sellerInfo ?? {};
  const nextCity =
    body.cityOrGovernorate !== undefined
      ? String(body.cityOrGovernorate).trim()
      : existing.cityOrGovernorate ?? prevSeller.cityOrGovernorate ?? "";
  const nextPhone =
    body.sellerPhone !== undefined
      ? String(body.sellerPhone).trim()
      : prevSeller.phone ?? "";
  const nextWhatsapp =
    body.sellerWhatsapp !== undefined
      ? String(body.sellerWhatsapp).trim()
      : prevSeller.whatsapp ?? "";
  const nextAdditionalContact =
    body.additionalContact !== undefined
      ? String(body.additionalContact).trim()
      : prevSeller.additionalContact ?? "";

  if (!nextPhone && !nextWhatsapp && !nextAdditionalContact) {
    throw BadRequestException({
      message:
        "Please provide at least one contact method (phone number or additional contact details)",
    });
  }

  const nextPreferredMethods = resolvePreferredContactMethods({
    requested:
      body.preferredContactMethods ?? prevSeller.preferredContactMethods,
    phone: nextPhone,
    whatsapp: nextWhatsapp,
    additionalContact: nextAdditionalContact,
  });

  const nextExpiresAt =
    body.expiresAt !== undefined ? body.expiresAt : existing.expiresAt;

  const updateFields = {
    ...(body.title !== undefined ? { title: body.title.trim() } : {}),
    ...(body.category !== undefined ? { category: body.category } : {}),
    ...(body.description !== undefined
      ? { description: body.description.trim() }
      : {}),
    ...(body.productName !== undefined
      ? { productName: body.productName.trim() }
      : {}),
    ...(body.brandOrManufacturer !== undefined
      ? { brandOrManufacturer: body.brandOrManufacturer.trim() }
      : {}),
    ...(body.quantity !== undefined ? { quantity: body.quantity } : {}),
    ...(body.unitOfMeasurement !== undefined
      ? { unitOfMeasurement: body.unitOfMeasurement.trim() }
      : {}),
    priceType: nextPriceType,
    ...(body.priceBasis !== undefined ? { priceBasis: body.priceBasis } : {}),
    priceMinor: validatedPriceMinor,
    ...(body.currency !== undefined
      ? { currency: body.currency.trim().toUpperCase() }
      : {}),
    expiresAt: nextExpiresAt,
    ...(body.condition !== undefined ? { condition: body.condition } : {}),
    cityOrGovernorate: nextCity,
    imageFileIds: finalImageIds,
    sellerInfo: {
      ownerName: prevSeller.ownerName,
      pharmacyName: prevSeller.pharmacyName,
      cityOrGovernorate: nextCity,
      phone: nextPhone,
      whatsapp: nextWhatsapp,
      additionalContact: nextAdditionalContact,
      preferredContactMethods: nextPreferredMethods,
    },
  };

  let updated;
  try {
    updated = await repo.updateByIdAndOwner(listingId, ownerId, {
      $set: updateFields,
    });
  } catch (err) {
    await cleanupSavedMarketplaceFiles(savedNewImageDocs, deps);
    throw err;
  }
  if (!updated) {
    await cleanupSavedMarketplaceFiles(savedNewImageDocs, deps);
    throw NotFoundException({ message: "Marketplace listing not found" });
  }

  await audit({
    userId: ownerId,
    ownerId,
    action: ActivityActionEnum.MARKETPLACE_LISTING_UPDATED,
    entityType: "marketplace_listing",
    entityId: updated._id,
    newValues: {
      title: updated.title,
      category: updated.category,
      priceType: updated.priceType,
      priceMinor: updated.priceMinor,
    },
    ip,
  });

  return serializeMarketplaceListing(updated, ownerId, now);
};

export const updateMarketplaceListingStatus = async (
  id,
  body,
  user,
  ip,
  deps = {},
) => {
  assertOwnerActor(user);
  const repo = deps.repo ?? defaultRepo;
  const audit = deps.logActivity ?? logActivity;
  const now = deps.now ?? new Date();
  const ownerId = toObjectId(user._id);
  const listingId = toObjectId(id);

  const existing = await repo.findById(listingId);
  if (!existing) {
    throw NotFoundException({ message: "Marketplace listing not found" });
  }
  if (String(existing.ownerId) !== String(ownerId)) {
    throw ForbiddenException({
      message: "You can only change status of your own marketplace listings",
    });
  }

  const nextStatus = body.status;
  const updateFields = {
    status: nextStatus,
    statusChangedAt: now,
  };

  if (nextStatus === MarketplaceListingStatusEnum.PUBLISHED) {
    // Determine effective expiration date when publishing / reactivating
    const candidateExpiry =
      body.expiresAt !== undefined ? body.expiresAt : existing.expiresAt;
    if (candidateExpiry && new Date(candidateExpiry).getTime() <= now.getTime()) {
      // If publisher explicitly passed null, clear expiry; otherwise require a future date or clearing
      throw BadRequestException({
        message:
          "Cannot reactivate an expired listing with a past expiration date. Please set a future date or clear the expiration date.",
      });
    }
    if (body.expiresAt !== undefined) {
      updateFields.expiresAt = body.expiresAt;
    }
    updateFields.publishedAt = now;
    updateFields.soldAt = null;
  } else if (nextStatus === MarketplaceListingStatusEnum.SOLD) {
    updateFields.soldAt = now;
  }

  const updated = await repo.updateByIdAndOwner(listingId, ownerId, {
    $set: updateFields,
  });
  if (!updated) {
    throw NotFoundException({ message: "Marketplace listing not found" });
  }

  await audit({
    userId: ownerId,
    ownerId,
    action: ActivityActionEnum.MARKETPLACE_LISTING_STATUS_CHANGED,
    entityType: "marketplace_listing",
    entityId: updated._id,
    oldValues: { status: existing.status },
    newValues: { status: updated.status, expiresAt: updated.expiresAt },
    ip,
  });

  return serializeMarketplaceListing(updated, ownerId, now);
};

export const deleteMarketplaceListing = async (id, user, ip, deps = {}) => {
  assertOwnerActor(user);
  const repo = deps.repo ?? defaultRepo;
  const audit = deps.logActivity ?? logActivity;
  const ownerId = toObjectId(user._id);
  const listingId = toObjectId(id);

  const existing = await repo.findById(listingId);
  if (!existing) {
    throw NotFoundException({ message: "Marketplace listing not found" });
  }
  if (String(existing.ownerId) !== String(ownerId)) {
    throw ForbiddenException({
      message: "You can only delete your own marketplace listings",
    });
  }

  await repo.deleteByIdAndOwner(listingId, ownerId);

  await audit({
    userId: ownerId,
    ownerId,
    action: ActivityActionEnum.MARKETPLACE_LISTING_DELETED,
    entityType: "marketplace_listing",
    entityId: existing._id,
    oldValues: {
      title: existing.title,
      category: existing.category,
      status: existing.status,
    },
    ip,
  });

  return { deleted: true, _id: String(existing._id) };
};
