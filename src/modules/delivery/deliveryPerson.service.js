import {
  ActivityActionEnum,
  DeliveryPersonTypeEnum,
  RoleEnum,
  BRANCH_SCOPED_ROLES,
} from "../../common/enum/index.js";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import {
  encryptSensitive,
  maskNationalId,
} from "../../common/security/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import {
  buildMeta,
  escapeRegex,
  parsePagination,
  toObjectId,
} from "../../common/utils/index.js";
import {
  DeliveryPersonModel,
  PharmacyModel,
  UserModel,
} from "../../DB/models/index.js";
import { normalizePhoneNumber } from "../customer/phone.util.js";
import { allowedBranchFilter } from "../../middleware/authorization.middleware.js";

const validateTenantBranches = async (ownerId, branchIds = []) => {
  if (!branchIds?.length) return [];
  const uniqueIds = [...new Set(branchIds.map(String))];
  const count = await PharmacyModel.countDocuments({
    _id: { $in: uniqueIds.map(toObjectId) },
    ownerId,
  });
  if (count !== uniqueIds.length) {
    throw BadRequestException({
      message: "One or more selected branches do not belong to this pharmacy",
    });
  }
  return uniqueIds.map(toObjectId);
};

export const serializeDeliveryPerson = (doc) => {
  if (!doc) return null;
  return {
    _id: doc._id,
    ownerId: doc.ownerId,
    type: doc.type,
    employeeId: doc.employeeId?._id ?? doc.employeeId ?? null,
    employee: doc.employeeId?.fullName
      ? {
          _id: doc.employeeId._id,
          fullName: doc.employeeId.fullName,
          email: doc.employeeId.email,
          phone: doc.employeeId.phone,
          status: doc.employeeId.status,
        }
      : null,
    branchIds: (doc.branchIds ?? []).map((b) => (b?._id ? b._id : b)),
    branches: (doc.branchIds ?? [])
      .filter((b) => b && typeof b === "object" && b.name)
      .map((b) => ({ _id: b._id, name: b.name })),
    fullName: doc.fullName,
    phone: doc.phone,
    secondaryPhone: doc.secondaryPhone ?? null,
    vehicleType: doc.vehicleType ?? null,
    plateNumber: doc.plateNumber ?? null,
    companyName: doc.companyName ?? null,
    companyContactName: doc.companyContactName ?? null,
    companyContactPhone: doc.companyContactPhone ?? null,
    nationalIdMasked: doc.nationalIdMasked ?? null,
    notes: doc.notes ?? null,
    isActive: Boolean(doc.isActive),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
};

export const listDeliveryPersonnel = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["createdAt", "fullName", "type", "isActive"],
    defaultSort: "createdAt:desc",
  });
  const filter = { ownerId: user.ownerId };
  if (query.type) filter.type = query.type;
  if (typeof query.isActive === "boolean") filter.isActive = query.isActive;
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) {
    const branchMatch =
      typeof branchScope === "object" && Array.isArray(branchScope.$in)
        ? { $in: branchScope.$in.map(toObjectId) }
        : toObjectId(branchScope);
    filter.$or = [{ branchIds: { $size: 0 } }, { branchIds: branchMatch }];
  }
  if (query.search?.trim()) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i");
    const searchClause = [
      { fullName: rx },
      { phone: rx },
      { companyName: rx },
      { plateNumber: rx },
    ];
    if (filter.$or) {
      filter.$and = [{ $or: filter.$or }, { $or: searchClause }];
      delete filter.$or;
    } else {
      filter.$or = searchClause;
    }
  }

  const [rows, total] = await Promise.all([
    DeliveryPersonModel.find(filter)
      .sort(p.sort)
      .skip(p.skip)
      .limit(p.limit)
      .populate("employeeId", "fullName email phone status")
      .populate("branchIds", "name")
      .lean(),
    DeliveryPersonModel.countDocuments(filter),
  ]);

  return {
    count: rows.length,
    data: rows.map(serializeDeliveryPerson),
    meta: buildMeta({ ...p, total }),
  };
};

export const listAssignableDeliveryPersonnel = async (query, user) => {
  const filter = { ownerId: user.ownerId, isActive: true };
  const branchScope = allowedBranchFilter(user, query.branchId);
  if (branchScope) {
    const branchMatch =
      typeof branchScope === "object" && Array.isArray(branchScope.$in)
        ? { $in: branchScope.$in.map(toObjectId) }
        : toObjectId(branchScope);
    filter.$or = [{ branchIds: { $size: 0 } }, { branchIds: branchMatch }];
  }
  if (query.search?.trim()) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i");
    const searchClause = [
      { fullName: rx },
      { phone: rx },
      { companyName: rx },
    ];
    if (filter.$or) {
      filter.$and = [{ $or: filter.$or }, { $or: searchClause }];
      delete filter.$or;
    } else {
      filter.$or = searchClause;
    }
  }

  const rows = await DeliveryPersonModel.find(filter)
    .sort({ type: 1, fullName: 1 })
    .limit(100)
    .populate("employeeId", "fullName email phone status")
    .populate("branchIds", "name")
    .lean();

  return rows.map(serializeDeliveryPerson);
};

export const createDeliveryPerson = async (input, user, ip) => {
  let employeeId = null;
  let fullName = input.fullName?.trim() || "";
  let phone = input.phone?.trim() || "";

  if (input.type === DeliveryPersonTypeEnum.INTERNAL_EMPLOYEE) {
    if (!input.employeeId) {
      throw BadRequestException({
        message: "employeeId is required for internal employee delivery personnel",
      });
    }
    const staff = await UserModel.findOne({
      _id: input.employeeId,
      ownerId: user.ownerId,
      role: { $in: BRANCH_SCOPED_ROLES },
    }).lean();
    if (!staff) {
      throw NotFoundException({
        message: "Staff employee not found in this pharmacy",
      });
    }
    employeeId = staff._id;
    fullName = fullName || staff.fullName;
    phone = phone || staff.phone || "";
  } else if (input.type === DeliveryPersonTypeEnum.EXTERNAL_COMPANY) {
    if (!input.companyName?.trim()) {
      throw BadRequestException({
        message: "Company name is required for external delivery companies",
      });
    }
    fullName = fullName || input.companyName.trim();
  }

  if (!fullName || fullName.length < 2) {
    throw BadRequestException({ message: "Full name is required" });
  }
  if (!phone) {
    throw BadRequestException({ message: "Phone number is required" });
  }

  const branchIds = await validateTenantBranches(user.ownerId, input.branchIds);
  const normalizedPhone = normalizePhoneNumber(phone);
  const nationalIdMasked = input.nationalId ? maskNationalId(input.nationalId) : null;
  const nationalIdEncrypted = input.nationalId
    ? encryptSensitive(input.nationalId)
    : null;

  try {
    const [created] = await DeliveryPersonModel.create([
      {
        ownerId: user.ownerId,
        type: input.type,
        employeeId,
        branchIds,
        fullName,
        phone,
        normalizedPhone,
        secondaryPhone: input.secondaryPhone?.trim() || null,
        vehicleType: input.vehicleType?.trim() || null,
        plateNumber: input.plateNumber?.trim() || null,
        companyName: input.companyName?.trim() || null,
        companyContactName: input.companyContactName?.trim() || null,
        companyContactPhone: input.companyContactPhone?.trim() || null,
        nationalIdMasked,
        nationalIdEncrypted,
        notes: input.notes?.trim() || null,
        isActive: input.isActive ?? true,
        createdBy: user._id,
        updatedBy: user._id,
      },
    ]);

    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      action: ActivityActionEnum.DELIVERY_PERSON_CREATED,
      entityType: "delivery_person",
      entityId: created._id,
      newValues: {
        type: created.type,
        fullName: created.fullName,
        phone: created.phone,
        companyName: created.companyName,
      },
      ip,
    });

    const populated = await DeliveryPersonModel.findById(created._id)
      .populate("employeeId", "fullName email phone status")
      .populate("branchIds", "name")
      .lean();
    return serializeDeliveryPerson(populated);
  } catch (err) {
    if (err.code === 11000) {
      throw ConflictException({
        message: "This employee is already registered as a delivery person",
      });
    }
    throw err;
  }
};

export const updateDeliveryPerson = async (id, input, user, ip) => {
  const existing = await DeliveryPersonModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!existing) {
    throw NotFoundException({ message: "Delivery person not found" });
  }

  const prevSnapshot = {
    fullName: existing.fullName,
    phone: existing.phone,
    type: existing.type,
    isActive: existing.isActive,
  };

  if (input.branchIds !== undefined) {
    existing.branchIds = await validateTenantBranches(
      user.ownerId,
      input.branchIds,
    );
  }
  if (input.fullName !== undefined) existing.fullName = input.fullName.trim();
  if (input.phone !== undefined) {
    existing.phone = input.phone.trim();
    existing.normalizedPhone = normalizePhoneNumber(existing.phone);
  }
  if (input.secondaryPhone !== undefined) {
    existing.secondaryPhone = input.secondaryPhone?.trim() || null;
  }
  if (input.vehicleType !== undefined) {
    existing.vehicleType = input.vehicleType?.trim() || null;
  }
  if (input.plateNumber !== undefined) {
    existing.plateNumber = input.plateNumber?.trim() || null;
  }
  if (input.companyName !== undefined) {
    existing.companyName = input.companyName?.trim() || null;
  }
  if (input.companyContactName !== undefined) {
    existing.companyContactName = input.companyContactName?.trim() || null;
  }
  if (input.companyContactPhone !== undefined) {
    existing.companyContactPhone = input.companyContactPhone?.trim() || null;
  }
  if (input.nationalId !== undefined) {
    existing.nationalIdMasked = input.nationalId
      ? maskNationalId(input.nationalId)
      : null;
    existing.nationalIdEncrypted = input.nationalId
      ? encryptSensitive(input.nationalId)
      : null;
  }
  if (input.notes !== undefined) existing.notes = input.notes?.trim() || null;
  if (input.isActive !== undefined) existing.isActive = input.isActive;
  existing.updatedBy = user._id;

  await existing.save();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    action: ActivityActionEnum.DELIVERY_PERSON_UPDATED,
    entityType: "delivery_person",
    entityId: existing._id,
    oldValues: prevSnapshot,
    newValues: {
      fullName: existing.fullName,
      phone: existing.phone,
      type: existing.type,
      isActive: existing.isActive,
    },
    ip,
  });

  const populated = await DeliveryPersonModel.findById(existing._id)
    .populate("employeeId", "fullName email phone status")
    .populate("branchIds", "name")
    .lean();
  return serializeDeliveryPerson(populated);
};

export const toggleDeliveryPersonStatus = async (id, isActive, user, ip) => {
  const existing = await DeliveryPersonModel.findOne({
    _id: id,
    ownerId: user.ownerId,
  });
  if (!existing) {
    throw NotFoundException({ message: "Delivery person not found" });
  }
  const previous = existing.isActive;
  existing.isActive = Boolean(isActive);
  existing.updatedBy = user._id;
  await existing.save();

  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    action: ActivityActionEnum.DELIVERY_PERSON_UPDATED,
    entityType: "delivery_person",
    entityId: existing._id,
    oldValues: { isActive: previous },
    newValues: { isActive: existing.isActive },
    ip,
  });

  const populated = await DeliveryPersonModel.findById(existing._id)
    .populate("employeeId", "fullName email phone status")
    .populate("branchIds", "name")
    .lean();
  return serializeDeliveryPerson(populated);
};
