import { HELP_ARTICLES, HELP_CATALOG_VERSION } from "./help.catalog.js";

/**
 * Service abstraction over Help Center articles.
 * Currently reads from the versioned bilingual catalog; can be swapped to a
 * MongoDB collection later without modifying controllers or frontend consumers.
 */
export const listHelpArticles = async ({ q, category } = {}) => {
  let items = HELP_ARTICLES;
  if (category && category !== "all") {
    items = items.filter((a) => a.category === category);
  }
  if (q && String(q).trim()) {
    const needle = String(q).trim().toLowerCase();
    items = items.filter((a) => {
      const hay = [
        a.title,
        a.titleAr,
        a.summary,
        a.summaryAr,
        ...(a.steps || []),
        ...(a.stepsAr || []),
        ...(a.tags || []),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(needle);
    });
  }

  const categories = [...new Set(HELP_ARTICLES.map((a) => a.category))];
  return {
    version: HELP_CATALOG_VERSION,
    categories,
    count: items.length,
    data: items,
  };
};
