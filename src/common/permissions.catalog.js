// Single source of truth for Owner-Controlled 8-Category Granular Staff Permissions.
// Preserves all 6 legacy permission keys for 100% backward compatibility.

export const PERMISSION_CATEGORIES = [
  {
    key: "purchasing",
    permissions: [
      { key: "canViewPurchases", default: true },
      { key: "canCreatePurchases", default: true },
      { key: "canUsePurchaseOcr", default: true },
      { key: "canUsePurchaseScanner", default: true },
      { key: "canEditPurchases", default: true },
      { key: "canApprovePurchases", default: false },
      { key: "canRejectPurchases", default: false },
      { key: "canCreatePurchaseReturns", default: false },
      { key: "canApprovePurchaseReturns", default: false },
      { key: "canRecordSupplierPayments", default: false },
      { key: "canViewSupplierLedger", default: false },
    ],
  },
  {
    key: "sales",
    permissions: [
      { key: "canAccessPos", default: true },
      { key: "canCreateSales", default: true },
      { key: "canApplyDiscounts", default: false },
      { key: "canApproveDiscounts", default: false },
      { key: "canRecordMultiMethodPayments", default: true },
      { key: "canProcessReturns", default: false },
      { key: "canApproveReturns", default: false },
      { key: "canViewSalesHistory", default: true },
      { key: "canManageDeliveryInvoices", default: true },
      { key: "canReconcileDeliveryCash", default: false },
      { key: "canCancelDeliveryInvoices", default: false },
    ],
  },
  {
    key: "medicines",
    permissions: [
      { key: "canViewMedicines", default: true },
      { key: "canViewReferenceCatalog", default: true },
      { key: "canCreateMedicines", default: false },
      { key: "canEditMedicines", default: false },
      { key: "canRegisterBarcodes", default: false },
      { key: "canImportCatalog", default: false },
      { key: "canVerifyMedicines", default: false },
    ],
  },
  {
    key: "inventory",
    permissions: [
      { key: "canViewInventory", default: true },
      { key: "canViewBatches", default: true },
      { key: "canPerformStockAdjustments", default: false },
      { key: "canViewStockAlerts", default: true },
      { key: "canViewNearExpiryAlerts", default: true },
      { key: "canRequestTransfers", default: true },
      { key: "canApproveTransfers", default: false },
    ],
  },
  {
    key: "customers",
    permissions: [
      { key: "canViewCustomers", default: true },
      { key: "canCreateCustomers", default: true },
      { key: "canEditCustomers", default: true },
      { key: "canViewCustomerHistory", default: true },
      { key: "canViewCustomerBalances", default: true },
      { key: "canViewCustomerLedger", default: true },
      { key: "canRecordCustomerCollections", default: false },
    ],
  },
  {
    key: "branches",
    permissions: [
      { key: "canSearchCrossBranch", default: true },
      { key: "canManageTransfers", default: false },
    ],
  },
  {
    key: "financial",
    permissions: [
      { key: "canViewSalesReports", default: false },
      { key: "canViewPurchaseReports", default: false },
      { key: "canViewProfitReports", default: false },
      { key: "canViewRefunds", default: false },
      { key: "canViewSupplierCredits", default: false },
      { key: "canPerformDailyClosing", default: false },
      { key: "canViewDailyFinancialReports", default: false },
      { key: "canReopenDailyClosing", default: false },
      { key: "canExportReports", default: false },
    ],
  },
  {
    key: "admin",
    permissions: [
      { key: "canRecordDrawerExpenses", default: false },
      { key: "canManageSettings", default: false },
      { key: "canManageDeliveryPersonnel", default: false },
      { key: "canManageShiftSchedules", default: false },
    ],
  },
];

export const BOOLEAN_PERMISSION_KEYS = PERMISSION_CATEGORIES.flatMap((c) =>
  c.permissions.map((p) => p.key),
);

export const buildMongoosePermissionFields = () => {
  const fields = {
    maxDiscountBps: { type: Number, default: 0, min: 0, max: 10000 },
  };
  for (const cat of PERMISSION_CATEGORIES) {
    for (const p of cat.permissions) {
      fields[p.key] = { type: Boolean, default: p.default };
    }
  }
  return fields;
};
