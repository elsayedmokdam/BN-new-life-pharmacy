import {
  BatchStatusEnum,
  BranchStatusEnum,
  isBranchScopedRole,
  PurchaseStatusEnum,
  RoleEnum,
  StockStatusEnum,
  UserStatusEnum,
} from "../../common/enum/index.js";
import { AI_ASSISTANT_DB_TIMEOUT_MS } from "../../config.js";
import {
  escapeRegex,
  resolvePeriod,
  toObjectId,
} from "../../common/utils/index.js";
import {
  CustomerModel,
  ExpenseModel,
  MedicineBarcodeModel,
  MedicineModel,
  PharmacyModel,
  PharmacyStockModel,
  PurchaseInvoiceItemModel,
  PurchaseInvoiceModel,
  SalesInvoiceItemModel,
  SalesInvoiceModel,
  StaffPharmacyModel,
  StockBatchModel,
  SupplierModel,
  UserModel,
} from "../../DB/models/index.js";
import {
  computeFinancialSummary,
  computeInventoryValuation,
} from "../accounting/profit.service.js";
import {
  getDeadStockReport,
  getExpiryAlerts,
  getLowStockAlerts,
} from "../inventory/inventory.service.js";
import { buildBarcodeMatchClause } from "../medicine/barcodeSearch.service.js";

const minorToMajor = (minor) =>
  minor === null || minor === undefined ? null : Number((minor / 100).toFixed(2));

const hasPerm = (user, key) =>
  user.role === RoleEnum.OWNER || user.permissions?.[key] === true;

const hasAnyPerm = (user, keys) =>
  user.role === RoleEnum.OWNER || keys.some((k) => user.permissions?.[k] === true);

const permissionDenied = (reason) => ({
  allowed: false,
  code: "PERMISSION_DENIED",
  message: reason,
});

/**
 * Resolves an optional branch query (branchId or branchName) STRICTLY within
 * the authenticated user's authorized branches.
 *
 * - Never trusts arbitrary branchIds or ownerIds from AI arguments.
 * - If a branch-scoped user asks about an unauthorized branch, returns a
 *   structured `BRANCH_ACCESS_DENIED` result rather than leaking data.
 */
export const resolveAuthorizedBranchScope = (
  { branchId, branchName } = {},
  { user, authorizedBranches, selectedBranchId = null },
) => {
  const allowedIds = authorizedBranches.map((b) => String(b._id));
  const allowedSet = new Set(allowedIds);

  const requestedId = branchId ? String(branchId).trim() : "";
  const requestedName = branchName ? String(branchName).trim() : "";

  if (requestedId) {
    if (!allowedSet.has(requestedId)) {
      return {
        ok: false,
        error: permissionDenied(
          "You do not have access to the requested branch.",
        ),
      };
    }
    const found = authorizedBranches.find((b) => String(b._id) === requestedId);
    return {
      ok: true,
      branchIds: [requestedId],
      branchId: requestedId,
      scopeLabel: found?.name ?? requestedId,
    };
  }

  if (requestedName) {
    const lower = requestedName.toLowerCase();
    const exact = authorizedBranches.find(
      (b) => b.name.toLowerCase() === lower,
    );
    const partial =
      exact ??
      authorizedBranches.find(
        (b) =>
          b.name.toLowerCase().includes(lower) ||
          lower.includes(b.name.toLowerCase()),
      );
    if (!partial) {
      return {
        ok: false,
        error: {
          allowed: false,
          code: "BRANCH_NOT_FOUND_OR_UNAUTHORIZED",
          message: `Branch '${requestedName}' was not found among your authorized branches.`,
          authorizedBranchNames: authorizedBranches.map((b) => b.name),
        },
      };
    }
    return {
      ok: true,
      branchIds: [String(partial._id)],
      branchId: String(partial._id),
      scopeLabel: partial.name,
    };
  }

  if (selectedBranchId && allowedSet.has(String(selectedBranchId))) {
    const found = authorizedBranches.find(
      (b) => String(b._id) === String(selectedBranchId),
    );
    return {
      ok: true,
      branchIds: [String(selectedBranchId)],
      branchId: String(selectedBranchId),
      scopeLabel: found?.name ?? String(selectedBranchId),
    };
  }

  if (isBranchScopedRole(user.role)) {
    if (allowedIds.length === 0) {
      return {
        ok: false,
        error: permissionDenied("No branches are currently assigned to your account."),
      };
    }
    return {
      ok: true,
      branchIds: allowedIds,
      branchId: allowedIds.length === 1 ? allowedIds[0] : null,
      scopeLabel:
        allowedIds.length === 1
          ? authorizedBranches[0].name
          : `Authorized branches (${allowedIds.length})`,
    };
  }

  return {
    ok: true,
    branchIds: allowedIds,
    branchId: null,
    scopeLabel: `All branches (${allowedIds.length})`,
  };
};

const formatMedicineStockUnits = (availableBaseUnits, medicine) => {
  const isStrip =
    Boolean(medicine?.isStripBased) && Number(medicine?.stripsPerPack ?? 1) > 1;
  const stripsPerPack = isStrip ? Number(medicine.stripsPerPack) : 1;
  if (!isStrip) {
    return {
      availablePacks: availableBaseUnits,
      remainingStrips: 0,
      availableBaseUnits,
      isStripBased: false,
      stripsPerPack: 1,
      displayUnit: medicine?.unitOfMeasure || "pack",
    };
  }
  return {
    availablePacks: Math.floor(availableBaseUnits / stripsPerPack),
    remainingStrips: availableBaseUnits % stripsPerPack,
    availableBaseUnits,
    isStripBased: true,
    stripsPerPack,
    displayUnit: "pack/strip",
  };
};

const isDatabaseTimeoutError = (err) => {
  const code = err?.code;
  const name = String(err?.name ?? "");
  const msg = String(err?.message ?? "").toLowerCase();
  return (
    code === 50 ||
    code === "DATABASE_TIMEOUT" ||
    name === "MongoNetworkTimeoutError" ||
    msg.includes("maxtimems") ||
    msg.includes("exceeded time limit") ||
    msg.includes("buffering timed out")
  );
};

const withDbTimeout = (promise, ms = AI_ASSISTANT_DB_TIMEOUT_MS) => {
  const safeMs = Math.max(200, Number(ms) || 8000);
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error("Database query exceeded time limit");
      err.code = "DATABASE_TIMEOUT";
      reject(err);
    }, safeMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
};

const findTenantMedicines = async (ownerId, queryText, limit = 10) => {
  const clean = String(queryText ?? "").trim();
  if (!clean) return [];
  const rx = new RegExp(escapeRegex(clean), "i");

  // Only hit `medicine_barcodes` when input actually contains barcode-like digits
  const looksLikeBarcode = /\d{3,}/.test(clean);
  const bcClause = looksLikeBarcode ? buildBarcodeMatchClause("barcode", clean) : null;
  const alt = bcClause
    ? await MedicineBarcodeModel.find({
        ...bcClause,
        isActive: { $ne: false },
        $or: [{ ownerId: null }, { ownerId }],
      })
        .select("medicineId")
        .limit(30)
        .lean()
    : [];

  return MedicineModel.find({
    $and: [
      {
        $or: [
          { scope: "global", ownerId: null },
          { scope: "tenant", ownerId },
        ],
      },
      {
        $or: [
          { brandName: rx },
          { brandNameAr: rx },
          { genericName: rx },
          ...(looksLikeBarcode ? [{ barcode: clean }] : []),
          ...(alt.length ? [{ _id: { $in: alt.map((x) => x.medicineId) } }] : []),
        ],
      },
    ],
  })
    .select(
      "brandName brandNameAr genericName dosageForm strength manufacturer unitOfMeasure isStripBased stripsPerPack",
    )
    .limit(limit)
    .lean();
};

/**
 * Provider-agnostic read-only tool declarations exposed to the LLM.
 * ZERO write, create, update, delete, or raw-DB-query tools exist.
 */
export const AI_ASSISTANT_TOOL_DEFINITIONS = [
  {
    name: "get_pharmacy_overview",
    description:
      "Retrieve the pharmacy's business overview, currency, timezone, inventory settings (expiry alert days, slow stock days), and the list of branches the current user is authorized to access.",
    parameters: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "search_medicine_stock",
    description:
      "Search for a specific medicine by English name, Arabic name, generic/active ingredient, or barcode. Returns selling price, available quantity (packs and strips), stock status, nearest expiry date, total quantity across authorized branches, and a per-branch breakdown sorted from highest to lowest stock.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Medicine name (Arabic or English), generic name, or barcode.",
        },
        branchName: {
          type: "string",
          description: "Optional specific branch name to filter.",
        },
        branchId: {
          type: "string",
          description: "Optional specific branch ID to filter.",
        },
        includeOtherBranches: {
          type: "boolean",
          description:
            "Set true when the user asks if the medicine is available in another branch or across all branches.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "get_stock_alerts",
    description:
      "Retrieve inventory alerts: out-of-stock medicines, low-stock medicines, near-expiry / expiring soon batches, or dead/slow-moving stock within authorized branches.",
    parameters: {
      type: "object",
      properties: {
        alertType: {
          type: "string",
          enum: ["out_of_stock", "low_stock", "expiring_soon", "dead_stock"],
          description: "Type of stock alert to retrieve.",
        },
        branchName: { type: "string", description: "Optional branch name filter." },
        branchId: { type: "string", description: "Optional branch ID filter." },
        daysAhead: {
          type: "integer",
          description: "For expiring_soon: lookahead window in days (default 90).",
        },
        limit: {
          type: "integer",
          description: "Max items to return (1 to 30, default 15).",
        },
      },
      required: ["alertType"],
    },
  },
  {
    name: "get_medicine_batches",
    description:
      "Retrieve active batch details (batch number, expiry date, remaining quantity, branch) for a specific medicine.",
    parameters: {
      type: "object",
      properties: {
        medicineQuery: {
          type: "string",
          description: "Medicine name or barcode.",
        },
        branchName: { type: "string", description: "Optional branch name filter." },
        branchId: { type: "string", description: "Optional branch ID filter." },
      },
      required: ["medicineQuery"],
    },
  },
  {
    name: "get_branch_inventory_summary",
    description:
      "Summarize inventory stock health (total SKUs, in-stock, low-stock, out-of-stock counts, total units, and inventory valuation where authorized) for all authorized branches or a specific branch. Use to find which branch has the lowest or highest stock.",
    parameters: {
      type: "object",
      properties: {
        branchName: { type: "string", description: "Optional branch name filter." },
        branchId: { type: "string", description: "Optional branch ID filter." },
        includeValuation: {
          type: "boolean",
          description:
            "Set true only when the user specifically asks for inventory cost or retail valuation.",
        },
      },
    },
  },
  {
    name: "get_sales_summary",
    description:
      "Get real sales, revenue, invoice counts, discounts, returns, expenses, and (when permitted) COGS and net profit for a period such as today, yesterday, this_week, this_month, last_month, or custom dates.",
    parameters: {
      type: "object",
      properties: {
        period: {
          type: "string",
          enum: [
            "today",
            "yesterday",
            "this_week",
            "this_month",
            "last_month",
            "custom",
          ],
          description: "Time period to analyze (default: today).",
        },
        from: { type: "string", description: "Start date YYYY-MM-DD (for custom)." },
        to: { type: "string", description: "End date YYYY-MM-DD (for custom)." },
        branchName: { type: "string", description: "Optional branch name filter." },
        branchId: { type: "string", description: "Optional branch ID filter." },
      },
    },
  },
  {
    name: "get_top_selling_medicines",
    description:
      "Get top-selling medicines by quantity sold and revenue for a period (today, yesterday, this_week, this_month, last_month, or custom).",
    parameters: {
      type: "object",
      properties: {
        period: {
          type: "string",
          enum: [
            "today",
            "yesterday",
            "this_week",
            "this_month",
            "last_month",
            "custom",
          ],
        },
        from: { type: "string", description: "Start date YYYY-MM-DD." },
        to: { type: "string", description: "End date YYYY-MM-DD." },
        branchName: { type: "string", description: "Optional branch name filter." },
        branchId: { type: "string", description: "Optional branch ID filter." },
        limit: { type: "integer", description: "Max rows (default 10, max 25)." },
      },
    },
  },
  {
    name: "compare_branches_performance",
    description:
      "Compare sales, revenue, invoice count, expenses, and (if permitted) profit across all authorized branches for a time period. Use to identify which branch had the highest or lowest sales.",
    parameters: {
      type: "object",
      properties: {
        period: {
          type: "string",
          enum: [
            "today",
            "yesterday",
            "this_week",
            "this_month",
            "last_month",
            "custom",
          ],
        },
        from: { type: "string", description: "Start date YYYY-MM-DD." },
        to: { type: "string", description: "End date YYYY-MM-DD." },
      },
    },
  },
  {
    name: "get_purchase_records",
    description:
      "Retrieve recent purchase invoices, pending purchase invoices (draft or pending_review), latest purchases for a branch, or the last purchase price and supplier of a specific medicine.",
    parameters: {
      type: "object",
      properties: {
        mode: {
          type: "string",
          enum: ["recent", "pending", "medicine_history"],
          description: "Query mode: recent invoices, pending invoices, or last purchase history for a medicine.",
        },
        medicineQuery: {
          type: "string",
          description: "Required when mode is medicine_history.",
        },
        branchName: { type: "string", description: "Optional branch name filter." },
        branchId: { type: "string", description: "Optional branch ID filter." },
        limit: { type: "integer", description: "Max records (default 10, max 25)." },
      },
    },
  },
  {
    name: "get_suppliers_info",
    description:
      "List pharmacy suppliers, search for a supplier, or identify which suppliers supply a specific medicine based on purchase records.",
    parameters: {
      type: "object",
      properties: {
        search: { type: "string", description: "Optional supplier name search." },
        medicineQuery: {
          type: "string",
          description: "Optional medicine name to find suppliers who supplied it.",
        },
        limit: { type: "integer", description: "Max suppliers (default 15, max 25)." },
      },
    },
  },
  {
    name: "get_customers_summary",
    description:
      "Retrieve customer counts, search customers by name, or list customers with outstanding credit balances (when permitted).",
    parameters: {
      type: "object",
      properties: {
        search: { type: "string", description: "Optional customer name search." },
        onlyWithBalance: {
          type: "boolean",
          description: "Set true to list customers with outstanding credit balances.",
        },
        limit: { type: "integer", description: "Max rows (default 10, max 20)." },
      },
    },
  },
  {
    name: "get_staff_summary",
    description:
      "Retrieve employees, roles (staff / branch_admin), statuses, and branch assignments for the pharmacy (Owner or authorized manager only).",
    parameters: {
      type: "object",
      properties: {
        branchName: { type: "string", description: "Optional branch name filter." },
        branchId: { type: "string", description: "Optional branch ID filter." },
      },
    },
  },
];

const TOOL_HANDLERS = {
  async get_pharmacy_overview(_args, ctx) {
    const { tenantSettings, authorizedBranches, user } = ctx;
    return {
      allowed: true,
      pharmacyName:
        tenantSettings.commercialName || tenantSettings.businessName || "Pharmacy",
      currency: tenantSettings.currency,
      timezone: tenantSettings.timezone,
      slowStockDays: tenantSettings.slowStockDays,
      expiryAlertDays: tenantSettings.expiryAlertDays,
      userRole: user.role,
      accessScope:
        user.role === RoleEnum.OWNER
          ? "account_wide"
          : "assigned_branches_only",
      authorizedBranches: authorizedBranches.map((b) => ({
        branchId: String(b._id),
        name: b.name,
        status: b.status,
        address: b.address || "",
      })),
    };
  },

  async search_medicine_stock(args, ctx) {
    const { user, tenantSettings, authorizedBranches, selectedBranchId } = ctx;
    if (!hasAnyPerm(user, ["canViewInventory", "canViewMedicines", "canAccessPos"])) {
      return permissionDenied("You do not have permission to view medicine inventory.");
    }

    const queryText = String(args?.query ?? "").trim();
    if (!queryText) {
      return { allowed: false, code: "INVALID_QUERY", message: "Medicine name or barcode is required." };
    }

    const ownerId = toObjectId(user.ownerId);
    const currency = tenantSettings.currency;

    // Cross-branch availability check for staff requires `canSearchCrossBranch`
    let targetBranches = authorizedBranches;
    let branchIds;
    if (args?.includeOtherBranches && isBranchScopedRole(user.role)) {
      if (hasPerm(user, "canSearchCrossBranch")) {
        const allTenantBranches = await PharmacyModel.find({
          ownerId,
          status: BranchStatusEnum.ACTIVE,
        })
          .select("_id name status")
          .lean();
        targetBranches = allTenantBranches;
        branchIds = allTenantBranches.map((b) => String(b._id));
      } else {
        return permissionDenied(
          "You do not have cross-branch search permission (`canSearchCrossBranch`). You can only view stock in your assigned branch(es).",
        );
      }
    } else {
      const scope = resolveAuthorizedBranchScope(args, {
        user,
        authorizedBranches,
        selectedBranchId,
      });
      if (!scope.ok) return scope.error;
      branchIds = scope.branchIds;
    }

    const meds = await findTenantMedicines(ownerId, queryText, 10);
    if (!meds.length) {
      return {
        allowed: true,
        found: false,
        query: queryText,
        matches: [],
        message: `No medicine matching '${queryText}' was found in the pharmacy catalog.`,
      };
    }

    const branchMap = new Map(targetBranches.map((b) => [String(b._id), b.name]));
    const stocks = await PharmacyStockModel.find({
      ownerId,
      branchId: { $in: branchIds.map((id) => toObjectId(id)) },
      medicineId: { $in: meds.map((m) => m._id) },
    })
      .select(
        "branchId medicineId availableQuantity sellingPriceMinor stripSellingPriceMinor nearestExpiryDate stockStatus minStockThreshold",
      )
      .lean();

    const stockByMed = new Map();
    for (const s of stocks) {
      const mid = String(s.medicineId);
      if (!stockByMed.has(mid)) stockByMed.set(mid, []);
      stockByMed.get(mid).push(s);
    }

    const matches = meds.map((m) => {
      const rows = stockByMed.get(String(m._id)) ?? [];
      const perBranch = rows
        .map((r) => ({
          branchId: String(r.branchId),
          branchName: branchMap.get(String(r.branchId)) ?? "Branch",
          ...formatMedicineStockUnits(r.availableQuantity ?? 0, m),
          sellingPriceMajor: minorToMajor(r.sellingPriceMinor ?? 0),
          stripSellingPriceMajor: minorToMajor(r.stripSellingPriceMinor),
          currency,
          stockStatus: r.stockStatus,
          nearestExpiryDate: r.nearestExpiryDate
            ? new Date(r.nearestExpiryDate).toISOString().slice(0, 10)
            : null,
        }))
        .sort((a, b) => b.availableBaseUnits - a.availableBaseUnits);

      const totalBaseUnits = perBranch.reduce(
        (sum, r) => sum + r.availableBaseUnits,
        0,
      );
      const totals = formatMedicineStockUnits(totalBaseUnits, m);

      return {
        medicineId: String(m._id),
        brandName: m.brandName,
        brandNameAr: m.brandNameAr || "",
        genericName: m.genericName || "",
        dosageForm: m.dosageForm || "",
        strength: m.strength || "",
        manufacturer: m.manufacturer || "",
        totalAcrossQueriedBranches: totals,
        highestStockBranch: perBranch[0]
          ? {
              branchName: perBranch[0].branchName,
              availablePacks: perBranch[0].availablePacks,
              remainingStrips: perBranch[0].remainingStrips,
            }
          : null,
        branches: perBranch,
      };
    });

    return {
      allowed: true,
      found: true,
      query: queryText,
      currency,
      queriedBranchCount: branchIds.length,
      matches,
    };
  },

  async get_stock_alerts(args, ctx) {
    const { user, authorizedBranches, selectedBranchId } = ctx;
    const alertType = args?.alertType || "low_stock";
    const limit = Math.min(30, Math.max(1, Number(args?.limit ?? 15) || 15));

    if (alertType === "expiring_soon") {
      if (!hasAnyPerm(user, ["canViewNearExpiryAlerts", "canViewStockAlerts", "canViewInventory"])) {
        return permissionDenied("You do not have permission to view near-expiry alerts.");
      }
    } else if (!hasAnyPerm(user, ["canViewStockAlerts", "canViewInventory"])) {
      return permissionDenied("You do not have permission to view stock alerts.");
    }

    const scope = resolveAuthorizedBranchScope(args, {
      user,
      authorizedBranches,
      selectedBranchId,
    });
    if (!scope.ok) return scope.error;

    const ownerId = toObjectId(user.ownerId);
    const branchIdParam = scope.branchId || undefined;

    if (alertType === "out_of_stock") {
      const rows = await PharmacyStockModel.find({
        ownerId,
        branchId: { $in: scope.branchIds.map((id) => toObjectId(id)) },
        availableQuantity: { $lte: 0 },
      })
        .sort({ updatedAt: -1 })
        .limit(limit)
        .populate("medicineId", "brandName brandNameAr genericName")
        .populate("branchId", "name")
        .lean();

      const totalCount = await PharmacyStockModel.countDocuments({
        ownerId,
        branchId: { $in: scope.branchIds.map((id) => toObjectId(id)) },
        availableQuantity: { $lte: 0 },
      });

      return {
        allowed: true,
        alertType,
        scope: scope.scopeLabel,
        totalOutOfStockCount: totalCount,
        items: rows.map((r) => ({
          medicine: r.medicineId?.brandName || r.medicineId?.brandNameAr || "Unknown",
          medicineAr: r.medicineId?.brandNameAr || "",
          branchName: r.branchId?.name || "",
          availableQuantity: r.availableQuantity ?? 0,
          sellingPriceMajor: minorToMajor(r.sellingPriceMinor ?? 0),
        })),
      };
    }

    if (alertType === "low_stock") {
      const rows = await getLowStockAlerts({ branchId: branchIdParam }, user);
      return {
        allowed: true,
        alertType,
        scope: scope.scopeLabel,
        totalLowStockCount: rows.length,
        items: rows.slice(0, limit).map((r) => ({
          medicine: r.medicineId?.brandName || r.medicineId?.brandNameAr || "Unknown",
          medicineAr: r.medicineId?.brandNameAr || "",
          branchName: r.branchId?.name || "",
          availableQuantity: r.availableQuantity ?? 0,
          minStockThreshold: r.minStockThreshold ?? 0,
          stockStatus: r.stockStatus,
        })),
      };
    }

    if (alertType === "expiring_soon") {
      const days = Math.min(365, Math.max(1, Number(args?.daysAhead ?? 90) || 90));
      const expiryReport = await getExpiryAlerts(
        { branchId: branchIdParam, days, limit: Math.min(limit * 2, 60) },
        user,
      );
      const buckets = expiryReport?.buckets ?? {};
      const flat = [
        ...(buckets.expired ?? []),
        ...(buckets.within30Days ?? []),
        ...(buckets.within60Days ?? []),
        ...(buckets.within90Days ?? []),
        ...(buckets.later ?? []),
      ];
      return {
        allowed: true,
        alertType,
        daysAhead: days,
        scope: scope.scopeLabel,
        counts: expiryReport?.counts ?? { total: flat.length },
        totalExpiringBatches: flat.length,
        items: flat.slice(0, limit).map((b) => ({
          medicine: b.medicineId?.brandName || b.medicineId?.brandNameAr || "Unknown",
          medicineAr: b.medicineId?.brandNameAr || "",
          branchName: b.branchId?.name || "",
          batchNumber: b.batchNumber,
          expiryDate: b.expiryDate
            ? new Date(b.expiryDate).toISOString().slice(0, 10)
            : null,
          daysUntilExpiry: b.daysUntilExpiry ?? null,
          remainingQuantity: b.remainingQuantity ?? 0,
        })),
      };
    }

    // dead_stock
    const deadReport = await getDeadStockReport(
      { branchId: branchIdParam, page: 1, limit },
      user,
    );
    const deadRows = Array.isArray(deadReport)
      ? deadReport
      : deadReport?.data ?? [];
    return {
      allowed: true,
      alertType: "dead_stock",
      scope: scope.scopeLabel,
      totalDeadStockCount: deadReport?.meta?.total ?? deadRows.length,
      items: deadRows.slice(0, limit).map((r) => ({
        medicine: r.medicineId?.brandName || r.medicineId?.brandNameAr || "Unknown",
        medicineAr: r.medicineId?.brandNameAr || "",
        branchName: r.branchId?.name || "",
        availableQuantity: r.availableQuantity ?? 0,
        lastSoldAt: r.lastSoldAt
          ? new Date(r.lastSoldAt).toISOString().slice(0, 10)
          : "never",
      })),
    };
  },

  async get_medicine_batches(args, ctx) {
    const { user, tenantSettings, authorizedBranches, selectedBranchId } = ctx;
    if (!hasAnyPerm(user, ["canViewBatches", "canViewInventory"])) {
      return permissionDenied("You do not have permission to view batch details.");
    }
    const scope = resolveAuthorizedBranchScope(args, {
      user,
      authorizedBranches,
      selectedBranchId,
    });
    if (!scope.ok) return scope.error;

    const ownerId = toObjectId(user.ownerId);
    const meds = await findTenantMedicines(ownerId, args?.medicineQuery, 5);
    if (!meds.length) {
      return { allowed: true, found: false, batches: [] };
    }

    const canSeeCost = hasAnyPerm(user, ["canViewPurchases", "canViewProfitReports"]);
    const batches = await StockBatchModel.find({
      ownerId,
      branchId: { $in: scope.branchIds.map((id) => toObjectId(id)) },
      medicineId: { $in: meds.map((m) => m._id) },
      remainingQuantity: { $gt: 0 },
      status: { $ne: BatchStatusEnum.DEPLETED },
    })
      .sort({ expiryDate: 1 })
      .limit(25)
      .populate("medicineId", "brandName brandNameAr isStripBased stripsPerPack")
      .populate("branchId", "name")
      .lean();

    return {
      allowed: true,
      found: true,
      currency: tenantSettings.currency,
      scope: scope.scopeLabel,
      batches: batches.map((b) => ({
        medicine: b.medicineId?.brandName || "",
        medicineAr: b.medicineId?.brandNameAr || "",
        branchName: b.branchId?.name || "",
        batchNumber: b.batchNumber,
        expiryDate: b.expiryDate
          ? new Date(b.expiryDate).toISOString().slice(0, 10)
          : null,
        ...formatMedicineStockUnits(b.remainingQuantity ?? 0, b.medicineId),
        status: b.status,
        ...(canSeeCost
          ? { unitPurchaseCostMajor: minorToMajor(b.unitPurchaseCostMinor) }
          : {}),
      })),
    };
  },

  async get_branch_inventory_summary(args, ctx) {
    const { user, tenantSettings, authorizedBranches, selectedBranchId } = ctx;
    if (!hasPerm(user, "canViewInventory")) {
      return permissionDenied("You do not have permission to view branch inventory summaries.");
    }
    const scope = resolveAuthorizedBranchScope(args, {
      user,
      authorizedBranches,
      selectedBranchId,
    });
    if (!scope.ok) return scope.error;

    const ownerId = toObjectId(user.ownerId);
    const branchObjectIds = scope.branchIds.map((id) => toObjectId(id));
    const branchMap = new Map(authorizedBranches.map((b) => [String(b._id), b.name]));

    const grouped = await PharmacyStockModel.aggregate([
      { $match: { ownerId, branchId: { $in: branchObjectIds } } },
      {
        $group: {
          _id: "$branchId",
          totalSkus: { $sum: 1 },
          totalUnits: { $sum: "$availableQuantity" },
          inStockCount: {
            $sum: { $cond: [{ $eq: ["$stockStatus", StockStatusEnum.IN_STOCK] }, 1, 0] },
          },
          lowStockCount: {
            $sum: { $cond: [{ $eq: ["$stockStatus", StockStatusEnum.LOW_STOCK] }, 1, 0] },
          },
          outOfStockCount: {
            $sum: {
              $cond: [
                {
                  $or: [
                    { $eq: ["$stockStatus", StockStatusEnum.OUT_OF_STOCK] },
                    { $lte: ["$availableQuantity", 0] },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
      { $sort: { totalUnits: 1 } },
    ]);

    const byId = new Map(grouped.map((g) => [String(g._id), g]));
    const canSeeValuation =
      Boolean(args?.includeValuation) &&
      hasAnyPerm(user, ["canViewProfitReports", "canViewDailyFinancialReports"]);

    // Execute optional branch valuations in parallel (never sequentially!)
    const branches = await Promise.all(
      scope.branchIds.map(async (bid) => {
        const row = byId.get(bid) ?? {
          totalSkus: 0,
          totalUnits: 0,
          inStockCount: 0,
          lowStockCount: 0,
          outOfStockCount: 0,
        };
        let valuation = null;
        if (canSeeValuation) {
          try {
            const val = await computeInventoryValuation({
              ownerId,
              branchId: bid,
              slowStockDays: tenantSettings.slowStockDays,
              timezone: tenantSettings.timezone,
            });
            valuation = {
              costValuationMajor: minorToMajor(val.totalCostMinor),
              retailValuationMajor: minorToMajor(val.totalRetailMinor),
            };
          } catch {
            valuation = null;
          }
        }
        return {
          branchId: bid,
          branchName: branchMap.get(bid) ?? "Branch",
          totalSkus: row.totalSkus,
          totalUnits: row.totalUnits,
          inStockCount: row.inStockCount,
          lowStockCount: row.lowStockCount,
          outOfStockCount: row.outOfStockCount,
          ...(valuation ? { valuation } : {}),
        };
      }),
    );

    branches.sort((a, b) => a.totalUnits - b.totalUnits);

    return {
      allowed: true,
      currency: tenantSettings.currency,
      lowestStockBranch: branches[0] ?? null,
      highestStockBranch: branches[branches.length - 1] ?? null,
      branches,
    };
  },

  async get_sales_summary(args, ctx) {
    const { user, tenantSettings, authorizedBranches, selectedBranchId } = ctx;
    if (!hasAnyPerm(user, ["canViewSalesHistory", "canViewSalesReports", "canViewDailyFinancialReports"])) {
      return permissionDenied("You do not have permission to view sales figures.");
    }
    const scope = resolveAuthorizedBranchScope(args, {
      user,
      authorizedBranches,
      selectedBranchId,
    });
    if (!scope.ok) return scope.error;

    const range =
      args?.from || args?.to
        ? resolvePeriod({
            period: "custom",
            from: args.from ?? args.to,
            to: args.to ?? args.from,
          })
        : resolvePeriod({ period: args?.period || "today" });

    const ownerId = toObjectId(user.ownerId);
    const canSeeProfit = hasPerm(user, "canViewProfitReports");
    const currency = tenantSettings.currency;

    // For a single branch or Owner account-wide, reuse `computeFinancialSummary` directly!
    if (scope.branchId || user.role === RoleEnum.OWNER) {
      const summary = await computeFinancialSummary({
        ownerId,
        branchId: scope.branchId || undefined,
        fromDate: range.fromDate,
        toDate: range.toDate,
      });

      return {
        allowed: true,
        scope: scope.scopeLabel,
        period: { period: range.period, from: range.from, to: range.to },
        currency,
        salesCount: summary.salesCount,
        grossSalesMajor: minorToMajor(summary.grossSalesMinor),
        discountsMajor: minorToMajor(summary.salesDiscountsMinor),
        returnsMajor: minorToMajor(summary.returnsTotalMinor),
        netRevenueMajor: minorToMajor(summary.netRevenueMinor),
        ...(canSeeProfit
          ? {
              cogsMajor: minorToMajor(summary.netCogsMinor),
              grossProfitMajor: minorToMajor(summary.grossProfitMinor),
              expensesMajor: minorToMajor(summary.expensesTotalMinor),
              netProfitMajor: minorToMajor(summary.netProfitMinor),
            }
          : {
              profitNote:
                "Detailed profit and cost figures are restricted to users with profit report permission.",
            }),
      };
    }

    // Multi-branch staff/branch_admin restricted to subset of branches: aggregate across their authorized branchIds only
    const branchObjectIds = scope.branchIds.map((id) => toObjectId(id));
    const [salesAgg] = await SalesInvoiceModel.aggregate([
      {
        $match: {
          ownerId,
          branchId: { $in: branchObjectIds },
          soldAt: { $gte: range.fromDate, $lte: range.toDate },
        },
      },
      {
        $group: {
          _id: null,
          salesCount: { $sum: 1 },
          totalRevenueMinor: { $sum: "$totalMinor" },
          discountsMinor: { $sum: "$discountMinor" },
          cogsMinor: { $sum: "$totalCogsMinor" },
          grossProfitMinor: { $sum: "$grossProfitMinor" },
        },
      },
    ]);

    return {
      allowed: true,
      scope: scope.scopeLabel,
      period: { period: range.period, from: range.from, to: range.to },
      currency,
      salesCount: salesAgg?.salesCount ?? 0,
      netRevenueMajor: minorToMajor(salesAgg?.totalRevenueMinor ?? 0),
      discountsMajor: minorToMajor(salesAgg?.discountsMinor ?? 0),
      ...(canSeeProfit
        ? {
            cogsMajor: minorToMajor(salesAgg?.cogsMinor ?? 0),
            grossProfitMajor: minorToMajor(salesAgg?.grossProfitMinor ?? 0),
          }
        : {
            profitNote:
              "Detailed profit and cost figures are restricted to users with profit report permission.",
          }),
    };
  },

  async get_top_selling_medicines(args, ctx) {
    const { user, tenantSettings, authorizedBranches, selectedBranchId } = ctx;
    if (!hasAnyPerm(user, ["canViewSalesHistory", "canViewSalesReports"])) {
      return permissionDenied("You do not have permission to view top-selling medicines.");
    }
    const scope = resolveAuthorizedBranchScope(args, {
      user,
      authorizedBranches,
      selectedBranchId,
    });
    if (!scope.ok) return scope.error;

    const range =
      args?.from || args?.to
        ? resolvePeriod({
            period: "custom",
            from: args.from ?? args.to,
            to: args.to ?? args.from,
          })
        : resolvePeriod({ period: args?.period || "this_week" });

    const limit = Math.min(25, Math.max(1, Number(args?.limit ?? 10) || 10));
    const ownerId = toObjectId(user.ownerId);
    const branchObjectIds = scope.branchIds.map((id) => toObjectId(id));

    // Single aggregation pipeline scoped to ownerId + branchIds + createdAt (no giant $in ID array in memory!)
    const rows = await SalesInvoiceItemModel.aggregate([
      {
        $match: {
          ownerId,
          branchId: { $in: branchObjectIds },
          createdAt: { $gte: range.fromDate, $lte: range.toDate },
        },
      },
      {
        $group: {
          _id: "$medicineNameSnapshot",
          quantitySold: {
            $sum: {
              $subtract: ["$quantity", { $ifNull: ["$returnedQuantity", 0] }],
            },
          },
          revenueMinor: { $sum: "$lineTotalMinor" },
          invoiceCount: { $sum: 1 },
        },
      },
      { $match: { quantitySold: { $gt: 0 } } },
      { $sort: { quantitySold: -1, revenueMinor: -1 } },
      { $limit: limit },
    ]);

    return {
      allowed: true,
      scope: scope.scopeLabel,
      period: { period: range.period, from: range.from, to: range.to },
      currency: tenantSettings.currency,
      items: rows.map((r) => ({
        medicineName: r._id,
        quantitySold: r.quantitySold,
        revenueMajor: minorToMajor(r.revenueMinor),
        invoiceLines: r.invoiceCount,
      })),
    };
  },

  async compare_branches_performance(args, ctx) {
    const { user, tenantSettings, authorizedBranches } = ctx;
    if (!hasAnyPerm(user, ["canViewSalesReports", "canViewDailyFinancialReports", "canViewSalesHistory"])) {
      return permissionDenied("You do not have permission to compare branch sales.");
    }
    if (authorizedBranches.length < 2 && isBranchScopedRole(user.role)) {
      return permissionDenied(
        "Branch comparison is only available across branches you are authorized to access.",
      );
    }

    const range =
      args?.from || args?.to
        ? resolvePeriod({
            period: "custom",
            from: args.from ?? args.to,
            to: args.to ?? args.from,
          })
        : resolvePeriod({ period: args?.period || "this_month" });

    const ownerId = toObjectId(user.ownerId);
    const branchObjectIds = authorizedBranches.map((b) => toObjectId(b._id));
    const canSeeProfit = hasPerm(user, "canViewProfitReports");

    const [salesByBranch, expensesByBranch] = await Promise.all([
      SalesInvoiceModel.aggregate([
        {
          $match: {
            ownerId,
            branchId: { $in: branchObjectIds },
            soldAt: { $gte: range.fromDate, $lte: range.toDate },
          },
        },
        {
          $group: {
            _id: "$branchId",
            salesCount: { $sum: 1 },
            revenueMinor: { $sum: "$totalMinor" },
            grossProfitMinor: { $sum: "$grossProfitMinor" },
          },
        },
      ]),
      ExpenseModel.aggregate([
        {
          $match: {
            ownerId,
            branchId: { $in: branchObjectIds },
            expenseDate: { $gte: range.fromDate, $lte: range.toDate },
          },
        },
        {
          $group: {
            _id: "$branchId",
            expensesMinor: { $sum: "$amountMinor" },
          },
        },
      ]),
    ]);

    const salesMap = new Map(salesByBranch.map((s) => [String(s._id), s]));
    const expMap = new Map(expensesByBranch.map((e) => [String(e._id), e]));

    const branches = authorizedBranches
      .map((b) => {
        const sid = String(b._id);
        const s = salesMap.get(sid);
        const e = expMap.get(sid);
        const revenueMinor = s?.revenueMinor ?? 0;
        const grossProfitMinor = s?.grossProfitMinor ?? 0;
        const expensesMinor = e?.expensesMinor ?? 0;
        return {
          branchId: sid,
          branchName: b.name,
          salesCount: s?.salesCount ?? 0,
          revenueMajor: minorToMajor(revenueMinor),
          ...(canSeeProfit
            ? {
                grossProfitMajor: minorToMajor(grossProfitMinor),
                expensesMajor: minorToMajor(expensesMinor),
                netProfitMajor: minorToMajor(grossProfitMinor - expensesMinor),
              }
            : {}),
        };
      })
      .sort((a, b) => (b.revenueMajor ?? 0) - (a.revenueMajor ?? 0));

    return {
      allowed: true,
      period: { period: range.period, from: range.from, to: range.to },
      currency: tenantSettings.currency,
      topBranch: branches[0] ?? null,
      branches,
    };
  },

  async get_purchase_records(args, ctx) {
    const { user, tenantSettings, authorizedBranches, selectedBranchId } = ctx;
    if (!hasAnyPerm(user, ["canViewPurchases", "canViewPurchaseReports"])) {
      return permissionDenied("You do not have permission to view purchase records.");
    }
    const scope = resolveAuthorizedBranchScope(args, {
      user,
      authorizedBranches,
      selectedBranchId,
    });
    if (!scope.ok) return scope.error;

    const ownerId = toObjectId(user.ownerId);
    const branchObjectIds = scope.branchIds.map((id) => toObjectId(id));
    const limit = Math.min(25, Math.max(1, Number(args?.limit ?? 10) || 10));
    const mode = args?.mode || "recent";
    const currency = tenantSettings.currency;

    if (mode === "medicine_history") {
      const meds = await findTenantMedicines(ownerId, args?.medicineQuery, 5);
      if (!meds.length) {
        return { allowed: true, mode, found: false, records: [] };
      }
      const items = await PurchaseInvoiceItemModel.find({
        ownerId,
        branchId: { $in: branchObjectIds },
        medicineId: { $in: meds.map((m) => m._id) },
      })
        .sort({ createdAt: -1 })
        .limit(limit)
        .populate("medicineId", "brandName brandNameAr")
        .populate("branchId", "name")
        .populate({
          path: "purchaseInvoiceId",
          select: "invoiceNumber invoiceDate status supplierId",
          populate: { path: "supplierId", select: "name" },
        })
        .lean();

      return {
        allowed: true,
        mode,
        found: items.length > 0,
        currency,
        scope: scope.scopeLabel,
        records: items.map((it) => ({
          medicine: it.medicineId?.brandName || it.medicineId?.brandNameAr || "",
          branchName: it.branchId?.name || "",
          invoiceNumber: it.purchaseInvoiceId?.invoiceNumber || "",
          invoiceDate: it.purchaseInvoiceId?.invoiceDate
            ? new Date(it.purchaseInvoiceId.invoiceDate).toISOString().slice(0, 10)
            : null,
          invoiceStatus: it.purchaseInvoiceId?.status || "",
          supplierName: it.purchaseInvoiceId?.supplierId?.name || "",
          quantity: it.quantity,
          bonusQuantity: it.bonusQuantity ?? 0,
          unitPurchasePriceMajor: minorToMajor(it.unitPurchasePriceMinor),
        })),
      };
    }

    const filter = {
      ownerId,
      branchId: { $in: branchObjectIds },
      ...(mode === "pending"
        ? {
            status: {
              $in: [PurchaseStatusEnum.DRAFT, PurchaseStatusEnum.PENDING_REVIEW],
            },
          }
        : {}),
    };

    const [invoices, totalCount] = await Promise.all([
      PurchaseInvoiceModel.find(filter)
        .sort({ invoiceDate: -1, createdAt: -1 })
        .limit(limit)
        .populate("branchId", "name")
        .populate("supplierId", "name")
        .lean(),
      PurchaseInvoiceModel.countDocuments(filter),
    ]);

    return {
      allowed: true,
      mode,
      currency,
      scope: scope.scopeLabel,
      totalCount,
      invoices: invoices.map((inv) => ({
        invoiceNumber: inv.invoiceNumber,
        invoiceDate: inv.invoiceDate
          ? new Date(inv.invoiceDate).toISOString().slice(0, 10)
          : null,
        status: inv.status,
        branchName: inv.branchId?.name || "",
        supplierName: inv.supplierId?.name || "",
        totalMajor: minorToMajor(inv.totalMinor),
      })),
    };
  },

  async get_suppliers_info(args, ctx) {
    const { user, tenantSettings, authorizedBranches } = ctx;
    if (!hasAnyPerm(user, ["canViewPurchases", "canViewPurchaseReports", "canViewSupplierLedger"])) {
      return permissionDenied("You do not have permission to view supplier information.");
    }

    const ownerId = toObjectId(user.ownerId);
    const limit = Math.min(25, Math.max(1, Number(args?.limit ?? 15) || 15));

    if (args?.medicineQuery && String(args.medicineQuery).trim()) {
      const meds = await findTenantMedicines(ownerId, args.medicineQuery, 5);
      if (!meds.length) {
        return { allowed: true, found: false, suppliers: [] };
      }
      const items = await PurchaseInvoiceItemModel.find({
        ownerId,
        branchId: { $in: authorizedBranches.map((b) => toObjectId(b._id)) },
        medicineId: { $in: meds.map((m) => m._id) },
      })
        .sort({ createdAt: -1 })
        .limit(40)
        .populate("medicineId", "brandName brandNameAr")
        .populate({
          path: "purchaseInvoiceId",
          select: "invoiceDate supplierId",
          populate: { path: "supplierId", select: "name phone status" },
        })
        .lean();

      const seen = new Map();
      for (const it of items) {
        const sup = it.purchaseInvoiceId?.supplierId;
        if (!sup) continue;
        const key = String(sup._id);
        if (!seen.has(key)) {
          seen.set(key, {
            supplierName: sup.name,
            phone: sup.phone || "",
            lastPurchasePriceMajor: minorToMajor(it.unitPurchasePriceMinor),
            lastPurchaseDate: it.purchaseInvoiceId?.invoiceDate
              ? new Date(it.purchaseInvoiceId.invoiceDate).toISOString().slice(0, 10)
              : null,
            medicine: it.medicineId?.brandName || "",
          });
        }
      }

      return {
        allowed: true,
        found: seen.size > 0,
        currency: tenantSettings.currency,
        suppliers: [...seen.values()].slice(0, limit),
      };
    }

    const filter = { ownerId };
    if (args?.search && String(args.search).trim()) {
      filter.name = new RegExp(escapeRegex(String(args.search).trim()), "i");
    }

    const suppliers = await SupplierModel.find(filter)
      .sort({ name: 1 })
      .limit(limit)
      .select("name phone status")
      .lean();

    return {
      allowed: true,
      count: suppliers.length,
      suppliers: suppliers.map((s) => ({
        name: s.name,
        phone: s.phone || "",
        status: s.status,
      })),
    };
  },

  async get_customers_summary(args, ctx) {
    const { user, tenantSettings } = ctx;
    if (!hasPerm(user, "canViewCustomers")) {
      return permissionDenied("You do not have permission to view customer records.");
    }
    const ownerId = toObjectId(user.ownerId);
    const limit = Math.min(20, Math.max(1, Number(args?.limit ?? 10) || 10));
    const canSeeBalances = hasPerm(user, "canViewCustomerBalances");

    if (args?.onlyWithBalance && !canSeeBalances) {
      return permissionDenied("You do not have permission to view customer balances.");
    }

    const filter = { ownerId };
    if (args?.search && String(args.search).trim()) {
      filter.name = new RegExp(escapeRegex(String(args.search).trim()), "i");
    }
    if (args?.onlyWithBalance) {
      filter.creditBalanceMinor = { $gt: 0 };
    }

    const [totalCustomers, rows] = await Promise.all([
      CustomerModel.countDocuments({ ownerId }),
      CustomerModel.find(filter)
        .sort(args?.onlyWithBalance ? { creditBalanceMinor: -1 } : { createdAt: -1 })
        .limit(limit)
        .select("name customerType creditBalanceMinor")
        .lean(),
    ]);

    return {
      allowed: true,
      currency: tenantSettings.currency,
      totalCustomers,
      customers: rows.map((c) => ({
        name: c.name,
        type: c.customerType || "individual",
        ...(canSeeBalances
          ? { creditBalanceMajor: minorToMajor(c.creditBalanceMinor ?? 0) }
          : {}),
      })),
    };
  },

  async get_staff_summary(args, ctx) {
    const { user, authorizedBranches, selectedBranchId } = ctx;
    if (user.role !== RoleEnum.OWNER && !hasPerm(user, "canManageSettings")) {
      return permissionDenied(
        "Employee and branch assignment summaries are restricted to the Pharmacy Owner or authorized managers.",
      );
    }

    const scope = resolveAuthorizedBranchScope(args, {
      user,
      authorizedBranches,
      selectedBranchId,
    });
    if (!scope.ok) return scope.error;

    const ownerId = toObjectId(user.ownerId);
    const branchMap = new Map(authorizedBranches.map((b) => [String(b._id), b.name]));

    const assignments = await StaffPharmacyModel.find({
      ownerId,
      branchId: { $in: scope.branchIds.map((id) => toObjectId(id)) },
    })
      .select("staffId branchId")
      .lean();

    const branchesByStaff = new Map();
    for (const a of assignments) {
      const sid = String(a.staffId);
      if (!branchesByStaff.has(sid)) branchesByStaff.set(sid, []);
      const bName = branchMap.get(String(a.branchId));
      if (bName) branchesByStaff.get(sid).push(bName);
    }

    const staffFilter = {
      ownerId,
      role: { $in: [RoleEnum.STAFF, RoleEnum.BRANCH_ADMIN] },
      ...(scope.branchId
        ? { _id: { $in: [...branchesByStaff.keys()].map((id) => toObjectId(id)) } }
        : {}),
    };

    const staffDocs = await UserModel.find(staffFilter)
      .sort({ fullName: 1 })
      .limit(50)
      .select("fullName role status")
      .lean();

    return {
      allowed: true,
      scope: scope.scopeLabel,
      totalStaff: staffDocs.length,
      activeStaff: staffDocs.filter((s) => s.status === UserStatusEnum.ACTIVE).length,
      staff: staffDocs.map((s) => ({
        fullName: s.fullName,
        role: s.role,
        status: s.status,
        assignedBranches: branchesByStaff.get(String(s._id)) ?? [],
      })),
    };
  },
};

/**
 * Intent-aware selective tool routing: trims tool declarations sent to the AI
 * provider when a question clearly targets a specific domain, reducing prompt
 * tokens and Gemini tool-selection latency while preserving full capability for
 * multi-domain, ambiguous, or follow-up queries.
 */
export const selectToolsForQuery = (message, { hasHistory = false } = {}) => {
  const text = String(message ?? "").toLowerCase();
  if (!text || hasHistory) {
    return AI_ASSISTANT_TOOL_DEFINITIONS;
  }

  const wanted = new Set();

  const matchesInventory =
    /(stock|available|avail|quantit|box|boxes|strip|price|cost|panadol|augmentin|medicine|drug|expir|batch|out of stock|low stock|dead stock|متوفر|متاح|مخزون|رصيد|كمي|علب|شريط|سعر|دواء|أدوية|صلاحية|انتهاء|نافد|نواقص|تشغيلة|بنادول|أوجمنتين)/i.test(
      text,
    );
  const matchesSales =
    /(sale|sales|revenue|profit|sold|selling|income|today|yesterday|week|month|expense|مبيعات|إيراد|ربح|أرباح|أكثر مبيع|اليوم|أمس|الأسبوع|الشهر|مصروف|صافي)/i.test(
      text,
    );
  const matchesPurchases =
    /(purchase|supplier|invoice|pending|buy|bought|مشتريات|فاتورة شراء|مورد|موردين|معلق|آخر سعر شراء)/i.test(
      text,
    );
  const matchesBranches =
    /(branch|branches|compare|highest|lowest|فرع|فروع|قارن|مقارنة|أعلى|أقل)/i.test(
      text,
    );
  const matchesPeople =
    /(customer|client|balance|credit|staff|employee|cashier|عميل|عملاء|رصيد عميل|موظف|موظفين|كاشير)/i.test(
      text,
    );

  if (matchesInventory) {
    wanted.add("search_medicine_stock");
    wanted.add("get_stock_alerts");
    wanted.add("get_medicine_batches");
    wanted.add("get_branch_inventory_summary");
  }
  if (matchesSales) {
    wanted.add("get_sales_summary");
    wanted.add("get_top_selling_medicines");
    wanted.add("compare_branches_performance");
  }
  if (matchesPurchases) {
    wanted.add("get_purchase_records");
    wanted.add("get_suppliers_info");
  }
  if (matchesBranches) {
    wanted.add("get_pharmacy_overview");
    wanted.add("get_branch_inventory_summary");
    wanted.add("compare_branches_performance");
    if (matchesInventory) wanted.add("search_medicine_stock");
  }
  if (matchesPeople) {
    wanted.add("get_customers_summary");
    wanted.add("get_staff_summary");
  }

  // If no clear single-domain match (e.g., general summary or greeting), expose full read-only toolset
  if (wanted.size === 0) {
    return AI_ASSISTANT_TOOL_DEFINITIONS;
  }

  wanted.add("get_pharmacy_overview");
  return AI_ASSISTANT_TOOL_DEFINITIONS.filter((def) => wanted.has(def.name));
};

/**
 * Executes a single whitelisted read-only tool call with strict tenant & RBAC
 * checks and a hard database query time cap (`AI_ASSISTANT_DB_TIMEOUT_MS`).
 * Any unknown or write-like tool name is unconditionally rejected.
 */
export const executeAssistantTool = async (toolName, rawArgs, ctx) => {
  const handler = TOOL_HANDLERS[toolName];
  if (!handler) {
    return {
      allowed: false,
      code: "READ_ONLY_MODE",
      message: `Tool '${String(toolName)}' is not available. The AI Pharmacy Assistant is strictly read-only.`,
    };
  }
  const dbTimeoutMs = ctx?.dbTimeoutMs ?? AI_ASSISTANT_DB_TIMEOUT_MS;
  try {
    const safeArgs = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
    return await withDbTimeout(handler(safeArgs, ctx), dbTimeoutMs);
  } catch (err) {
    if (isDatabaseTimeoutError(err)) {
      return {
        allowed: false,
        code: "DATABASE_TIMEOUT",
        message: "The database query for this tool timed out.",
      };
    }
    return {
      allowed: false,
      code: "TOOL_EXECUTION_ERROR",
      message: err?.message || "Failed to retrieve the requested business data.",
    };
  }
};
