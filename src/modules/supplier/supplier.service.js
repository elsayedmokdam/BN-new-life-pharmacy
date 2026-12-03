import { ActivityActionEnum } from "../../common/enum/index.js";
import {
  ConflictException,
  NotFoundException,
} from "../../common/exceptions/index.js";
import { logActivity } from "../../common/services/activity.service.js";
import {
  buildMeta,
  escapeRegex,
  parsePagination,
} from "../../common/utils/index.js";
import { SupplierModel } from "../../DB/models/index.js";

export const listSuppliers = async (query, user) => {
  const p = parsePagination(query, {
    sortable: ["name", "createdAt", "status"],
    defaultSort: "name:asc",
    maxLimit: 200,
  });
  const filter = { ownerId: user.ownerId };
  if (query.status) filter.status = query.status;
  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search), "i");
    filter.$or = [{ name: rx }, { phone: rx }, { email: rx }];
  }
  const [data, total] = await Promise.all([
    SupplierModel.find(filter).sort(p.sort).skip(p.skip).limit(p.limit).lean(),
    SupplierModel.countDocuments(filter),
  ]);
  return { count: data.length, data, meta: buildMeta({ ...p, total }) };
};

export const createSupplier = async (input, user, ip) => {
  try {
    const [doc] = await SupplierModel.create([
      { ...input, ownerId: user.ownerId, createdBy: user._id },
    ]);
    await logActivity({
      userId: user._id,
      ownerId: user.ownerId,
      action: ActivityActionEnum.SUPPLIER_CREATED,
      entityType: "supplier",
      entityId: doc._id,
      newValues: input,
      ip,
    });
    return doc.toObject();
  } catch (e) {
    if (e.code === 11000) {
      throw ConflictException({
        message: "A supplier with this name already exists",
      });
    }
    throw e;
  }
};

export const updateSupplier = async (id, patch, user, ip) => {
  const doc = await SupplierModel.findOne({ _id: id, ownerId: user.ownerId });
  if (!doc) throw NotFoundException({ message: "Supplier not found" });
  const oldValues = { name: doc.name, phone: doc.phone, status: doc.status };
  Object.assign(doc, patch);
  try {
    await doc.save();
  } catch (e) {
    if (e.code === 11000) {
      throw ConflictException({
        message: "A supplier with this name already exists",
      });
    }
    throw e;
  }
  await logActivity({
    userId: user._id,
    ownerId: user.ownerId,
    action: ActivityActionEnum.SUPPLIER_UPDATED,
    entityType: "supplier",
    entityId: doc._id,
    oldValues,
    newValues: patch,
    ip,
  });
  return doc.toObject();
};
