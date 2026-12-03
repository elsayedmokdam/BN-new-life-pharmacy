// Thin generic repository (same signature style used in the previous project).
// Every function accepts `options.session` so it can run inside a MongoDB transaction.

export const create = async ({ model, data = [], options = {} } = {}) =>
  model.create(Array.isArray(data) ? data : [data], options);

export const find = async ({
  model,
  filter = {},
  select = "",
  options = {},
} = {}) => {
  let { page = 1, limit = 10, sort, populate, lean = true, session } = options;
  page = Math.max(1, Math.ceil(page));
  limit = Math.max(1, Math.ceil(limit));
  const skip = (page - 1) * limit;

  let doc = model.find(filter).select(select).skip(skip).limit(limit);
  if (sort) doc = doc.sort(sort);
  if (populate) doc = doc.populate(populate);
  if (lean) doc = doc.lean();
  if (session) doc = doc.session(session);

  const [data, total] = await Promise.all([
    doc,
    model.countDocuments(filter).session(session ?? null),
  ]);
  return {
    count: data.length,
    data,
    meta: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
};

export const findOne = async ({
  model,
  filter = {},
  select = "",
  options = {},
} = {}) => {
  const { lean = false, session, populate } = options;
  let doc = model.findOne(filter).select(select);
  if (populate) doc = doc.populate(populate);
  if (lean) doc = doc.lean();
  if (session) doc = doc.session(session);
  return doc.exec();
};

export const findById = async ({ model, id, select = "", options = {} } = {}) =>
  findOne({ model, filter: { _id: id }, select, options });

export const findOneAndUpdate = async ({
  model,
  filter = {},
  update = {},
  options = {},
} = {}) =>
  model.findOneAndUpdate(filter, update, {
    runValidators: true,
    returnDocument: "after",
    lean: true,
    ...options,
  });

export const findByIdAndUpdate = async ({
  model,
  id,
  update = {},
  options = {},
} = {}) =>
  findOneAndUpdate({
    model,
    filter: { _id: id },
    update: { $set: update, $inc: { __v: 1 } },
    options,
  });

export const updateMany = async ({
  model,
  filter = {},
  update = {},
  options = {},
} = {}) => model.updateMany(filter, update, options);

export const deleteOne = async ({ model, filter = {}, options = {} } = {}) =>
  model.deleteOne(filter, options);

export const deleteMany = async ({ model, filter = {}, options = {} } = {}) =>
  model.deleteMany(filter, options);

export const aggregate = async ({ model, pipeline = [], options = {} } = {}) =>
  model.aggregate(pipeline, options);
