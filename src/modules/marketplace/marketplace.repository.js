import { MarketplaceListingModel } from "../../DB/models/index.js";

/**
 * Persistence abstraction for Pharmacy Owners Marketplace listings.
 * Keeps queries cleanly separated from business logic and allows injecting
 * deterministic in-memory stores for unit testing.
 */
export const marketplaceRepository = {
  create: (doc) => MarketplaceListingModel.create(doc),

  findById: (id) => MarketplaceListingModel.findById(id).lean(),

  findOne: (filter) => MarketplaceListingModel.findOne(filter).lean(),

  findPaged: ({ filter, sort, skip, limit }) =>
    MarketplaceListingModel.find(filter).sort(sort).skip(skip).limit(limit).lean(),

  count: (filter) => MarketplaceListingModel.countDocuments(filter),

  distinctLocations: (filter) =>
    MarketplaceListingModel.distinct("cityOrGovernorate", filter),

  updateByIdAndOwner: (id, ownerId, update) =>
    MarketplaceListingModel.findOneAndUpdate(
      { _id: id, ownerId },
      update,
      { new: true, runValidators: true },
    ).lean(),

  incrementViews: (id) =>
    MarketplaceListingModel.updateOne({ _id: id }, { $inc: { viewsCount: 1 } }),

  deleteByIdAndOwner: (id, ownerId) =>
    MarketplaceListingModel.findOneAndDelete({ _id: id, ownerId }).lean(),

  findAllByOwnerForCounts: (ownerId) =>
    MarketplaceListingModel.find({ ownerId })
      .select("status expiresAt")
      .lean(),
};
