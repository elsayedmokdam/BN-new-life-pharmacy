/** Parses ?page=&limit=&sort=field:asc|desc (only whitelisted fields). */
export const parsePagination = (
  query = {},
  { sortable = [], defaultSort = "createdAt:desc", maxLimit = 100 } = {},
) => {
  const page = Math.max(1, parseInt(query.page ?? "1", 10) || 1);
  const limit = Math.min(
    maxLimit,
    Math.max(1, parseInt(query.limit ?? "10", 10) || 10),
  );
  const [field, dir] = String(query.sort ?? defaultSort).split(":");
  const [dField, dDir] = defaultSort.split(":");
  const ok = sortable.includes(field);
  const safeField = ok ? field : dField;
  const safeDir = (ok ? dir : dDir) === "asc" ? 1 : -1;
  return {
    page,
    limit,
    skip: (page - 1) * limit,
    sort: { [safeField]: safeDir, _id: safeDir },
  };
};

export const buildMeta = ({ page, limit, total }) => ({
  page,
  limit,
  total,
  totalPages: Math.max(1, Math.ceil(total / limit)),
});

/** Escapes user input before using it in a RegExp. */
export const escapeRegex = (s = "") =>
  String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
