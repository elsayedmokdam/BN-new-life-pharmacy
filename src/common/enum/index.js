// Roles & Accounts
export const RoleEnum = {
  SUPER_ADMIN: "super_admin",
  OWNER: "owner",
  BRANCH_ADMIN: "branch_admin",
  STAFF: "staff",
};

/** Branch-scoped employee roles managed by the Pharmacy Owner (never Owner or Super Admin). */
export const BRANCH_SCOPED_ROLES = Object.freeze([
  RoleEnum.STAFF,
  RoleEnum.BRANCH_ADMIN,
]);

export const isBranchScopedRole = (role) =>
  role === RoleEnum.STAFF || role === RoleEnum.BRANCH_ADMIN;

export const UserStatusEnum = {
  ACTIVE: "active",
  INACTIVE: "inactive",
};

export const LanguageEnum = { EN: 0, AR: 1 };
export const LocaleCodeEnum = { AR: "ar", EN: "en" };
export const ThemeEnum = { LIGHT: "light", DARK: "dark", SYSTEM: "system" };

// Branches & Subscriptions
export const BranchStatusEnum = {
  ACTIVE: "active",
  INACTIVE: "inactive",
};

export const SubscriptionPlanStatusEnum = {
  ACTIVE: "active",
  ARCHIVED: "archived",
};

export const SubscriptionStatusEnum = {
  ACTIVE: "active",
  GRACE_PERIOD: "grace_period",
  EXPIRED: "expired",
  SUSPENDED: "suspended",
};

// Employee-recorded manual payment methods (NO external payment gateways)
export const PaymentMethodEnum = {
  CASH: "cash",
  WALLET: "wallet",
  BANK_TRANSFER: "bank_transfer",
  VISA: "visa",
};

export const SalePaymentSummaryEnum = {
  CASH: "cash",
  WALLET: "wallet",
  BANK_TRANSFER: "bank_transfer",
  VISA: "visa",
  MIXED: "mixed",
  CREDIT: "credit",
  UNPAID: "unpaid",
};

export const SalePaymentStatusEnum = {
  PAID: "paid",
  PARTIAL: "partial",
  UNPAID: "unpaid",
};

export const CustomerTypeEnum = {
  INDIVIDUAL: "individual",
  INSTITUTION: "institution",
};

export const CustomerLedgerTypeEnum = {
  SALE_CHARGE: "sale_charge",
  SALE_PAYMENT: "sale_payment",
  CREDIT_APPLIED: "credit_applied",
  OVERPAYMENT_CREDIT: "overpayment_credit",
  DEBT_COLLECTION: "debt_collection",
  SALES_RETURN_CREDIT: "sales_return_credit",
  MANUAL_ADJUSTMENT: "manual_adjustment",
};

export const DailyClosingStatusEnum = {
  CLOSED: "closed",
  REOPENED: "reopened",
};

// Medicine Catalog & Suppliers
export const MedicineScopeEnum = {
  GLOBAL: "global",
  TENANT: "tenant",
};

export const MedicineStatusEnum = {
  ACTIVE: "active",
  ARCHIVED: "archived",
};

export const MedicineDataSourceEnum = {
  EDA_OFFICIAL: "eda_official",
  VERIFIED_LOCAL: "verified_local",
  IMPORTED_UNVERIFIED: "imported_unverified",
  EXTERNAL_SUGGESTION: "external_suggestion",
  MANUAL: "manual",
};

export const MedicineVerificationStatusEnum = {
  VERIFIED: "verified",
  UNVERIFIED: "unverified",
  PENDING_REVIEW: "pending_review",
};

export const MedicineRegistrationStatusEnum = {
  REGISTERED: "registered",
  UNDER_REVIEW: "under_review",
  UNREGISTERED: "unregistered",
  UNKNOWN: "unknown",
};

export const DosageFormEnum = {
  TABLET: "Tablet",
  CAPSULE: "Capsule",
  SYRUP: "Syrup",
  INJECTION: "Injection",
  CREAM: "Cream",
  OINTMENT: "Ointment",
  SUPPOSITORY: "Suppository",
  DROPS: "Drops",
  SPRAY: "Spray",
  SUSPENSION: "Suspension",
  GEL: "Gel",
  SACHET: "Sachet",
  AMPOULE: "Ampoule",
  VIAL: "Vial",
  INHALER: "Inhaler",
  LOTION: "Lotion",
  SOLUTION: "Solution",
  POWDER: "Powder",
  OTHER: "Other",
};

export const PackagingTypeEnum = {
  WHOLE_PACK: "whole_pack",
  STRIP_PACK: "strip_pack",
  BOTTLE: "bottle",
  CREAM: "cream",
  OINTMENT: "ointment",
  AMPOULE: "ampoule",
  VIAL: "vial",
  SACHET: "sachet",
  SUPPOSITORY: "suppository",
  OTHER: "other",
};

// Includes legacy "tube" solely so existing un-migrated MongoDB records remain readable until migration runs
export const LegacyReadablePackagingTypes = [
  ...Object.values(PackagingTypeEnum),
  "tube",
];

export const SaleUnitEnum = {
  PACK: "pack",
  STRIP: "strip",
};

export const BarcodeFormatEnum = {
  EAN13: "ean13",
  EAN8: "ean8",
  UPCA: "upca",
  UPCE: "upce",
  CODE128: "code128",
  CODE39: "code39",
  ITF: "itf",
  GTIN14: "gtin14",
  GS1_DATAMATRIX: "gs1_datamatrix",
  GS1_128: "gs1_128",
  QR: "qr",
  OTHER: "other",
};

export const BarcodeTypeEnum = {
  PRIMARY: "primary",
  PACKAGE: "package",
  BOX: "box",
  STRIP: "strip",
  MANUFACTURER: "manufacturer",
  INTERNAL: "internal",
};

export const BarcodeSourceEnum = {
  MANUAL: "manual",
  SCANNER: "scanner",
  OCR: "ocr",
  EXTERNAL: "external",
};

export const SupplierStatusEnum = {
  ACTIVE: "active",
  INACTIVE: "inactive",
};

// Purchases & OCR
export const PurchaseStatusEnum = {
  DRAFT: "draft",
  PROCESSING: "processing",
  PENDING_REVIEW: "pending_review",
  APPROVED: "approved",
  REJECTED: "rejected",
  CANCELLED: "cancelled",
};

export const PurchaseSourceEnum = {
  MANUAL: "manual",
  OCR: "ocr",
};

export const DiscountTypeEnum = {
  PERCENT: "percent",
  AMOUNT: "amount",
};

export const OcrJobStatusEnum = {
  QUEUED: "queued",
  PROCESSING: "processing",
  COMPLETED: "completed",
  FAILED: "failed",
};

// Inventory & Batches
export const StockStatusEnum = {
  IN_STOCK: "in_stock",
  LOW_STOCK: "low_stock",
  OUT_OF_STOCK: "out_of_stock",
};

export const ForecastAlertLevelEnum = {
  NORMAL: "normal",
  APPROACHING_LOW: "approaching_low",
  WARNING: "warning",
  CRITICAL: "critical",
  OUT_OF_STOCK: "out_of_stock",
};

export const ForecastDataQualityEnum = {
  SUFFICIENT: "sufficient",
  INSUFFICIENT_DATA: "insufficient_data",
  NO_DEMAND: "no_demand",
};

export const MedicineRankEnum = {
  DIAMOND: "diamond",
  GOLD: "gold",
  SILVER: "silver",
  BRONZE: "bronze",
};

export const PrescriptionScanStatusEnum = {
  PROCESSING: "processing",
  READY_FOR_REVIEW: "ready_for_review",
  REVIEWED: "reviewed",
  CONFIRMED_TO_POS: "confirmed_to_pos",
  INVOICED: "invoiced",
  FAILED: "failed",
  DISCARDED: "discarded",
};

export const PrescriptionItemStatusEnum = {
  AVAILABLE: "available",
  OUT_OF_STOCK: "out_of_stock",
  NOT_FOUND: "not_found",
  NEEDS_REVIEW: "needs_review",
};

export const BatchStatusEnum = {
  ACTIVE: "active",
  DEPLETED: "depleted",
  EXPIRED: "expired",
  RESET: "reset",
};

export const StockMovementTypeEnum = {
  PURCHASE_IN: "purchase_in",
  PURCHASE_CANCEL_OUT: "purchase_cancel_out",
  PURCHASE_RETURN_OUT: "purchase_return_out",
  SALE_OUT: "sale_out",
  DELIVERY_CANCEL_IN: "delivery_cancel_in",
  RETURN_IN: "return_in",
  RETURN_DAMAGED_LOSS: "return_damaged_loss",
  ADJUSTMENT_IN: "adjustment_in",
  ADJUSTMENT_OUT: "adjustment_out",
  TRANSFER_IN: "transfer_in",
  TRANSFER_OUT: "transfer_out",
  STOCK_RESET: "stock_reset",
};

export const StockAdjustmentTypeEnum = {
  POSITIVE: "positive",
  NEGATIVE: "negative",
  DAMAGED: "damaged",
  EXPIRED: "expired",
  MISSING: "missing",
  PHYSICAL_CORRECTION: "physical_correction",
  STOCK_RESET: "stock_reset",
};

export const CostPolicyEnum = {
  WEIGHTED_AVERAGE: "weighted_average",
};

// Sales & Returns
export const SaleInvoiceTypeEnum = {
  IMMEDIATE: "immediate",
  DELIVERY: "delivery",
};

export const DeliveryStatusEnum = {
  PREPARING: "preparing",
  OUT_FOR_DELIVERY: "out_for_delivery",
  DELIVERED: "delivered",
  FAILED: "failed",
  PARTIALLY_RETURNED: "partially_returned",
  RETURNED: "returned",
  // Legacy backward-compatible statuses retained for reading older historical records
  DELIVERED_AWAITING_COLLECTION: "delivered_awaiting_collection",
  RETURNED_AWAITING_RECONCILIATION: "returned_awaiting_reconciliation",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
};

export const DeliveryCollectionStatusEnum = {
  PENDING_COLLECTION: "pending_collection",
  PARTIALLY_COLLECTED: "partially_collected",
  FULLY_COLLECTED: "fully_collected",
  RECONCILIATION_REQUIRED: "reconciliation_required",
};

export const DeliveryPersonTypeEnum = {
  INTERNAL_EMPLOYEE: "internal_employee",
  EXTERNAL_INDIVIDUAL: "external_individual",
  EXTERNAL_COMPANY: "external_company",
};

export const SaleStatusEnum = {
  COMPLETED: "completed",
  PENDING_DELIVERY: "pending_delivery",
  PARTIALLY_RETURNED: "partially_returned",
  FULLY_RETURNED: "fully_returned",
  CANCELLED: "cancelled",
};

export const SalePaymentKindEnum = {
  SALE: "sale",
  REFUND: "refund",
  CUSTOMER_COLLECTION: "customer_collection",
  DELIVERY_COLLECTION: "delivery_collection",
  DELIVERY_COLLECTION_REVERSAL: "delivery_collection_reversal",
};

export const AttendanceStatusEnum = {
  NOT_STARTED: "not_started",
  ON_TIME: "on_time",
  LATE: "late",
  MISSED: "missed",
  EXCUSED: "excused",
};

export const SupplierLedgerTypeEnum = {
  PURCHASE_APPROVED: "purchase_approved",
  PURCHASE_CANCELLED: "purchase_cancelled",
  SUPPLIER_PAYMENT: "supplier_payment",
  SUPPLIER_PAYMENT_REVERSAL: "supplier_payment_reversal",
  PURCHASE_RETURN_APPROVED: "purchase_return_approved",
  CREDIT_ADJUSTMENT: "credit_adjustment",
};

export const ExpenseGroupEnum = {
  OPERATING: "operating",
  EMPLOYEE_COMPENSATION: "employee_compensation",
  OTHER: "other",
};

export const ExpenseSourceTypeEnum = {
  MANUAL: "manual",
  EMPLOYEE_BONUS: "employee_bonus",
  EMPLOYEE_SALARY: "employee_salary",
};

export const SalaryFrequencyEnum = {
  MONTHLY: "monthly",
  WEEKLY: "weekly",
  DAILY: "daily",
};

export const EmployeeAdjustmentTypeEnum = {
  BONUS: "bonus",
  DEDUCTION: "deduction",
};

export const DeductionTreatmentEnum = {
  SALARY_OFFSET: "salary_offset",
  CASH_RECOVERY: "cash_recovery",
};

export const EmployeeAdjustmentStatusEnum = {
  PENDING_APPROVAL: "pending_approval",
  APPROVED: "approved",
  REJECTED: "rejected",
  PAID: "paid",
  REVERSED: "reversed",
};

export const ReturnConditionEnum = {
  SELLABLE: "sellable",
  DAMAGED: "damaged",
  EXPIRED: "expired",
  OPENED: "opened",
  QUARANTINED: "quarantined",
};

export const PurchaseReturnStatusEnum = {
  PENDING_APPROVAL: "pending_approval",
  APPROVED: "approved",
  REJECTED: "rejected",
};

export const TransferStatusEnum = {
  DRAFT: "draft",
  REQUESTED: "requested",
  APPROVED: "approved",
  IN_TRANSIT: "in_transit",
  PARTIALLY_RECEIVED: "partially_received",
  COMPLETED: "completed",
  REJECTED: "rejected",
  CANCELLED: "cancelled",
};

export const TransferDiscrepancyResolutionEnum = {
  WRITE_OFF: "write_off",
  RETURN_TO_SOURCE: "return_to_source",
  FOUND_RECEIVED: "found_received",
  ACCEPTED_LOSS: "accepted_loss",
};

// Shifts & Blind Cash Handover
export const ShiftStatusEnum = {
  OPEN: "open",
  CLOSED: "closed",
};

export const DiscrepancyStatusEnum = {
  BALANCED: "balanced",
  SURPLUS: "surplus",
  SHORTAGE: "shortage",
};

export const CashTransactionTypeEnum = {
  SALE: "sale",
  REFUND: "refund",
  CUSTOMER_COLLECTION: "customer_collection",
  DELIVERY_COLLECTION: "delivery_collection",
  DELIVERY_COLLECTION_REVERSAL: "delivery_collection_reversal",
  EXPENSE: "expense",
  EXPENSE_VOID_REVERSAL: "expense_void_reversal",
  SUPPLIER_PAYMENT: "supplier_payment",
  EMPLOYEE_PAYROLL: "employee_payroll",
  EMPLOYEE_RECOVERY: "employee_recovery",
  DEPOSIT: "deposit",
  WITHDRAWAL: "withdrawal",
};

export const CashDirectionEnum = {
  IN: "in",
  OUT: "out",
};

// Files
export const FileCategoryEnum = {
  PURCHASE_INVOICE: "purchase_invoice",
  EXPENSE_RECEIPT: "expense_receipt",
  SUBSCRIPTION_VOUCHER: "subscription_voucher",
  DELIVERY_RECEIPT: "delivery_receipt",
  SUPPLIER_PAYMENT_RECEIPT: "supplier_payment_receipt",
  PHARMACY_LOGO: "pharmacy_logo",
  PRESCRIPTION: "prescription",
  SUPPORT_ATTACHMENT: "support_attachment",
  PLATFORM_SERVICE_IMAGE: "platform_service_image",
  SERVICE_REQUEST_ATTACHMENT: "service_request_attachment",
  MARKETPLACE_LISTING_IMAGE: "marketplace_listing_image",
};

// Pharmacy Owners B2B Marketplace
export const MarketplaceCategoryEnum = {
  MEDICINES: "medicines",
  PHARMACY_SUPPLIES: "pharmacy_supplies",
  MEDICAL_EQUIPMENT: "medical_equipment",
  PHARMACY_FURNITURE: "pharmacy_furniture",
  OFFERS_TO_BUY: "offers_to_buy",
  PHARMACY_SERVICES: "pharmacy_services",
  OTHER: "other",
};

export const MarketplacePriceTypeEnum = {
  FIXED: "fixed",
  NEGOTIABLE: "negotiable",
  CONTACT_FOR_PRICE: "contact_for_price",
};

export const MarketplacePriceBasisEnum = {
  PER_UNIT: "per_unit",
  TOTAL: "total",
};

export const MarketplaceConditionEnum = {
  NEW: "new",
  SEALED: "sealed",
  LIKE_NEW: "like_new",
  USED_GOOD: "used_good",
  NEAR_EXPIRY: "near_expiry",
  NOT_APPLICABLE: "not_applicable",
};

export const MarketplaceListingStatusEnum = {
  DRAFT: "draft",
  PUBLISHED: "published",
  SOLD: "sold",
  UNAVAILABLE: "unavailable",
  EXPIRED: "expired",
};

export const MarketplaceContactMethodEnum = {
  PHONE: "phone",
  WHATSAPP: "whatsapp",
  OTHER: "other",
};

// Platform Services Marketplace
export const PlatformServiceCategoryEnum = {
  HARDWARE_EQUIPMENT: "hardware_equipment",
  INSTALLATION_MAINTENANCE: "installation_maintenance",
  PRINTING_BRANDING: "printing_branding",
  DIGITAL_SERVICES: "digital_services",
  TRAINING_CONSULTING: "training_consulting",
  OTHER_SERVICES: "other_services",
};

export const PlatformServicePricingModeEnum = {
  FIXED: "fixed",
  STARTING_FROM: "starting_from",
  PRICE_RANGE: "price_range",
  CUSTOM_QUOTATION: "custom_quotation",
  FREE: "free",
};

export const PlatformServicePlacementEnum = {
  OWNER_DASHBOARD: "owner_dashboard",
  OWNER_SERVICES_PAGE: "owner_services_page",
  OWNER_SIDEBAR: "owner_sidebar",
  OWNER_LOGIN_PAGE: "owner_login_page",
  OWNER_SETTINGS: "owner_settings",
  OWNER_SUBSCRIPTION: "owner_subscription",
};

export const ServiceRequestStatusEnum = {
  NEW_REQUEST: "new_request",
  UNDER_REVIEW: "under_review",
  CONTACTED: "contacted",
  QUOTATION_SENT: "quotation_sent",
  APPROVED: "approved",
  IN_PROGRESS: "in_progress",
  ON_HOLD: "on_hold",
  COMPLETED: "completed",
  REJECTED: "rejected",
  CANCELLED: "cancelled",
};

export const ServiceRequestSourceEnum = {
  AUTHENTICATED_OWNER: "authenticated_owner",
  PUBLIC_LEAD: "public_lead",
};

// Subscription Upgrade Requests
export const UpgradeRequestStatusEnum = {
  PENDING: "pending",
  CONTACTED: "contacted",
  NEGOTIATING: "negotiating",
  APPROVED: "approved",
  REJECTED: "rejected",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
};

export const ACTIVE_UPGRADE_REQUEST_STATUSES = [
  UpgradeRequestStatusEnum.PENDING,
  UpgradeRequestStatusEnum.CONTACTED,
  UpgradeRequestStatusEnum.NEGOTIATING,
];

export const PreferredContactMethodEnum = {
  PHONE: "phone",
  WHATSAPP: "whatsapp",
  EMAIL: "email",
};

// Help Center & Support Tickets
export const SupportTicketCategoryEnum = {
  TECHNICAL: "technical",
  BILLING_SUBSCRIPTION: "billing_subscription",
  ONBOARDING: "onboarding",
  INVENTORY_POS: "inventory_pos",
  FEATURE_QUESTION: "feature_question",
  OTHER: "other",
};

export const SupportTicketPriorityEnum = {
  LOW: "low",
  NORMAL: "normal",
  HIGH: "high",
  URGENT: "urgent",
};

export const SupportTicketStatusEnum = {
  OPEN: "open",
  IN_PROGRESS: "in_progress",
  WAITING_FOR_OWNER: "waiting_for_owner",
  RESOLVED: "resolved",
  CLOSED: "closed",
};

// Platform Announcements
export const AnnouncementTypeEnum = {
  PLATFORM_UPDATE: "platform_update",
  NEW_FEATURE: "new_feature",
  MAINTENANCE: "maintenance",
  IMPORTANT_NOTICE: "important_notice",
  SECURITY_NOTICE: "security_notice",
  PROMOTION: "promotion",
};

export const AnnouncementPriorityEnum = {
  INFO: "info",
  IMPORTANT: "important",
  CRITICAL: "critical",
};

export const AnnouncementTargetScopeEnum = {
  ALL: "all",
  PLANS: "plans",
  OWNERS: "owners",
};

export const AnnouncementStatusEnum = {
  DRAFT: "draft",
  PUBLISHED: "published",
  ARCHIVED: "archived",
};

// Owner Feedback & Feature Requests
export const FeedbackCategoryEnum = {
  FEATURE_REQUEST: "feature_request",
  IMPROVEMENT: "improvement",
  GENERAL_FEEDBACK: "general_feedback",
  BUG_REPORT: "bug_report",
};

export const FeedbackStatusEnum = {
  UNDER_REVIEW: "under_review",
  PLANNED: "planned",
  IMPLEMENTED: "implemented",
  REJECTED: "rejected",
};

// Notifications
export const NotificationTypeEnum = {
  LOW_STOCK: "low_stock",
  NEAR_EXPIRY: "near_expiry",
  EXPIRED_STOCK: "expired_stock",
  DEAD_STOCK: "dead_stock",
  SHIFT_HANDOVER: "shift_handover",
  SHIFT_LATE: "shift_late",
  CASH_DISCREPANCY: "cash_discrepancy",
  SUBSCRIPTION_EXPIRING: "subscription_expiring",
  SUBSCRIPTION_EXPIRED: "subscription_expired",
  SUBSCRIPTION_UPDATED: "subscription_updated",
  SUBSCRIPTION_UPGRADE_REQUEST: "subscription_upgrade_request",
  PURCHASE_PENDING_REVIEW: "purchase_pending_review",
  DELIVERY_PENDING_RECONCILIATION: "delivery_pending_reconciliation",
  DELIVERY_EXCEPTION: "delivery_exception",
  EMPLOYEE_ADJUSTMENT_PENDING: "employee_adjustment_pending",
  EMPLOYEE_ADJUSTMENT_DECIDED: "employee_adjustment_decided",
  SUPPORT_TICKET_CREATED: "support_ticket_created",
  SUPPORT_TICKET_UPDATED: "support_ticket_updated",
  PLATFORM_ANNOUNCEMENT: "platform_announcement",
  FEEDBACK_UPDATED: "feedback_updated",
  TRANSFER_REQUESTED: "transfer_requested",
  TRANSFER_DISPATCHED: "transfer_dispatched",
  TRANSFER_RECEIVED: "transfer_received",
  TRANSFER_PARTIAL_RECEIVED: "transfer_partial_received",
  TRANSFER_DISCREPANCY: "transfer_discrepancy",
  TRANSFER_CANCELLED: "transfer_cancelled",
  TRANSFER_REJECTED: "transfer_rejected",
  SERVICE_REQUEST_CREATED: "service_request_created",
  SERVICE_LEAD_CREATED: "service_lead_created",
  SERVICE_REQUEST_UPDATED: "service_request_updated",
  SERVICE_REQUEST_QUOTED: "service_request_quoted",
  SERVICE_REQUEST_INFO_REQUESTED: "service_request_info_requested",
  SERVICE_REQUEST_OWNER_REPLIED: "service_request_owner_replied",
  SYSTEM: "system",
};

export const WhatsappFrequencyEnum = {
  DAILY: "daily",
  WEEKLY: "weekly",
};

// Audit Logs
export const ActivityActionEnum = {
  LOGIN: "login",
  LOGIN_FAILED: "login_failed",
  OTP_FAILED: "otp_failed",
  LOGOUT: "logout",
  PASSWORD_CHANGED: "password_changed",
  PASSWORD_RESET: "password_reset",
  OWNER_CREATED: "owner_created",
  OWNER_UPDATED: "owner_updated",
  OWNER_STATUS_CHANGED: "owner_status_changed",
  SUBSCRIPTION_PLAN_CREATED: "subscription_plan_created",
  SUBSCRIPTION_PLAN_UPDATED: "subscription_plan_updated",
  SUBSCRIPTION_PLAN_SYNCED: "subscription_plan_synced",
  SUBSCRIPTION_CREATED: "subscription_created",
  SUBSCRIPTION_RENEWED: "subscription_renewed",
  SUBSCRIPTION_STATUS_CHANGED: "subscription_status_changed",
  SUBSCRIPTION_CASH_COLLECTED: "subscription_cash_collected",
  BRANCH_CREATED: "branch_created",
  BRANCH_UPDATED: "branch_updated",
  BRANCH_STATUS_CHANGED: "branch_status_changed",
  STAFF_CREATED: "staff_created",
  STAFF_UPDATED: "staff_updated",
  STAFF_ROLE_CHANGED: "staff_role_changed",
  STAFF_BRANCHES_CHANGED: "staff_branches_changed",
  STAFF_PERMISSIONS_CHANGED: "staff_permissions_changed",
  STAFF_STATUS_CHANGED: "staff_status_changed",
  STAFF_PASSWORD_RESET: "staff_password_reset",
  USER_GEOFENCE_UPDATED: "user_geofence_updated",
  MEDICINE_CREATED: "medicine_created",
  MEDICINE_UPDATED: "medicine_updated",
  MEDICINE_ARCHIVED: "medicine_archived",
  MEDICINE_VERIFIED: "medicine_verified",
  MEDICINE_CATALOG_IMPORTED: "medicine_catalog_imported",
  BARCODE_REGISTERED: "barcode_registered",
  BARCODE_UPDATED: "barcode_updated",
  BARCODE_DEACTIVATED: "barcode_deactivated",
  SUPPLIER_CREATED: "supplier_created",
  SUPPLIER_UPDATED: "supplier_updated",
  CUSTOMER_CREATED: "customer_created",
  CUSTOMER_UPDATED: "customer_updated",
  CUSTOMER_COLLECTION_RECORDED: "customer_collection_recorded",
  CUSTOMER_BALANCE_ADJUSTED: "customer_balance_adjusted",
  DAILY_CLOSING_COMPLETED: "daily_closing_completed",
  DAILY_CLOSING_REOPENED: "daily_closing_reopened",
  PURCHASE_CREATED: "purchase_created",
  PURCHASE_UPDATED: "purchase_updated",
  PURCHASE_APPROVED: "purchase_approved",
  PURCHASE_REJECTED: "purchase_rejected",
  PURCHASE_CANCELLED: "purchase_cancelled",
  PURCHASE_RETURN_CREATED: "purchase_return_created",
  PURCHASE_RETURN_APPROVED: "purchase_return_approved",
  PURCHASE_RETURN_REJECTED: "purchase_return_rejected",
  SUPPLIER_CREDIT_CREATED: "supplier_credit_created",
  OCR_JOB_CREATED: "ocr_job_created",
  PRESCRIPTION_SCANNED: "prescription_scanned",
  PRESCRIPTION_REVIEWED: "prescription_reviewed",
  PRESCRIPTION_CONFIRMED: "prescription_confirmed",
  PRESCRIPTION_IMAGE_ACCESSED: "prescription_image_accessed",
  PRESCRIPTION_IMAGE_PURGED: "prescription_image_purged",
  STOCK_ADJUSTED: "stock_adjusted",
  STOCK_REMOVED: "stock_removed",
  STOCK_RESET: "stock_reset",
  TRANSFER_REQUESTED: "transfer_requested",
  TRANSFER_APPROVED: "transfer_approved",
  TRANSFER_DISPATCHED: "transfer_dispatched",
  TRANSFER_RECEIVED: "transfer_received",
  TRANSFER_DISCREPANCY_RESOLVED: "transfer_discrepancy_resolved",
  TRANSFER_COMPLETED: "transfer_completed",
  TRANSFER_REJECTED: "transfer_rejected",
  TRANSFER_CANCELLED: "transfer_cancelled",
  SALE_CREATED: "sale_created",
  RETURN_CREATED: "return_created",
  RETURN_INSPECTED: "return_inspected",
  SHIFT_OPENED: "shift_opened",
  CASH_MOVEMENT_RECORDED: "cash_movement_recorded",
  SHIFT_HANDOVER_COMPLETED: "shift_handover_completed",
  EXPENSE_CREATED: "expense_created",
  EXPENSE_UPDATED: "expense_updated",
  EXPENSE_DELETED: "expense_deleted",
  DELIVERY_PERSON_CREATED: "delivery_person_created",
  DELIVERY_PERSON_UPDATED: "delivery_person_updated",
  DELIVERY_DISPATCHED: "delivery_dispatched",
  DELIVERY_STATUS_UPDATED: "delivery_status_updated",
  DELIVERY_CASH_COLLECTED: "delivery_cash_collected",
  DELIVERY_COLLECTION_REVERSED: "delivery_collection_reversed",
  DELIVERY_OVERCOLLECTION_APPROVED: "delivery_overcollection_approved",
  DELIVERY_FAILED_RETURNED: "delivery_failed_returned",
  DELIVERY_CANCELLED: "delivery_cancelled",
  SHIFT_SCHEDULE_CREATED: "shift_schedule_created",
  SHIFT_SCHEDULE_UPDATED: "shift_schedule_updated",
  ATTENDANCE_UPDATED: "attendance_updated",
  SUPPLIER_PAYMENT_RECORDED: "supplier_payment_recorded",
  SUPPLIER_PAYMENT_REVERSED: "supplier_payment_reversed",
  EMPLOYEE_SALARY_UPDATED: "employee_salary_updated",
  EMPLOYEE_ADJUSTMENT_CREATED: "employee_adjustment_created",
  EMPLOYEE_ADJUSTMENT_APPROVED: "employee_adjustment_approved",
  EMPLOYEE_ADJUSTMENT_REJECTED: "employee_adjustment_rejected",
  EMPLOYEE_ADJUSTMENT_REVERSED: "employee_adjustment_reversed",
  EMPLOYEE_PAYROLL_PAID: "employee_payroll_paid",
  PHARMACY_PROFILE_UPDATED: "pharmacy_profile_updated",
  PHARMACY_LOGO_UPDATED: "pharmacy_logo_updated",
  PLATFORM_CONTACT_UPDATED: "platform_contact_updated",
  UPGRADE_REQUEST_CREATED: "upgrade_request_created",
  UPGRADE_REQUEST_UPDATED: "upgrade_request_updated",
  UPGRADE_REQUEST_CANCELLED: "upgrade_request_cancelled",
  UPGRADE_REQUEST_FULFILLED: "upgrade_request_fulfilled",
  SUPPORT_TICKET_CREATED: "support_ticket_created",
  SUPPORT_TICKET_REPLIED: "support_ticket_replied",
  SUPPORT_TICKET_STATUS_CHANGED: "support_ticket_status_changed",
  ANNOUNCEMENT_CREATED: "announcement_created",
  ANNOUNCEMENT_UPDATED: "announcement_updated",
  ANNOUNCEMENT_ARCHIVED: "announcement_archived",
  FEEDBACK_SUBMITTED: "feedback_submitted",
  FEEDBACK_UPDATED: "feedback_updated",
  WORKSPACE_VISIBILITY_UPDATED: "workspace_visibility_updated",
  PLATFORM_SERVICE_CREATED: "platform_service_created",
  PLATFORM_SERVICE_UPDATED: "platform_service_updated",
  PLATFORM_SERVICE_ARCHIVED: "platform_service_archived",
  PLATFORM_SERVICE_DELETED: "platform_service_deleted",
  SERVICE_REQUEST_CREATED: "service_request_created",
  SERVICE_LEAD_CREATED: "service_lead_created",
  SERVICE_REQUEST_UPDATED: "service_request_updated",
  SERVICE_REQUEST_CANCELLED: "service_request_cancelled",
  SERVICE_REQUEST_LEAD_LINKED: "service_request_lead_linked",
  WHATSAPP_CONNECTED: "whatsapp_connected",
  WHATSAPP_RECONNECTED: "whatsapp_reconnected",
  WHATSAPP_DISCONNECTED: "whatsapp_disconnected",
  WHATSAPP_CONNECTION_FAILED: "whatsapp_connection_failed",
  WHATSAPP_TEMPLATES_UPDATED: "whatsapp_templates_updated",
  GEOFENCE_VERIFIED: "geofence_verified",
  GEOFENCE_LOGIN_BLOCKED: "geofence_login_blocked",
  GEOFENCE_ACCESS_DENIED: "geofence_access_denied",
  GEOFENCE_LOCATION_INVALID: "geofence_location_invalid",
  GEOFENCE_PERMISSION_DENIED: "geofence_permission_denied",
  GEOFENCE_CONFIG_UPDATED: "geofence_config_updated",
  GEOFENCE_CONFIG_UNAUTHORIZED: "geofence_config_unauthorized",
  MARKETPLACE_LISTING_CREATED: "marketplace_listing_created",
  MARKETPLACE_LISTING_UPDATED: "marketplace_listing_updated",
  MARKETPLACE_LISTING_STATUS_CHANGED: "marketplace_listing_status_changed",
  MARKETPLACE_LISTING_DELETED: "marketplace_listing_deleted",
  AI_ASSISTANT_QUERY: "ai_assistant_query",
  AI_CONVERSATION_DELETED: "ai_conversation_deleted",
  SETTINGS_UPDATED: "settings_updated",
};

export const WhatsappConnectionStatusEnum = {
  DISCONNECTED: "disconnected",
  PENDING: "pending",
  CONNECTED: "connected",
  TOKEN_EXPIRED: "token_expired",
  ERROR: "error",
};

export const WhatsappMessageStatusEnum = {
  QUEUED: "queued",
  SENT: "sent",
  DELIVERED: "delivered",
  READ: "read",
  FAILED: "failed",
  RECEIVED: "received",
};

export const WhatsappEventTypeEnum = {
  SALES_INVOICE_CONFIRMATION: "sales_invoice_confirmation",
  DELIVERY_ORDER_CREATED: "delivery_order_created",
  DELIVERY_STATUS_UPDATE: "delivery_status_update",
  PENDING_DELIVERY_UPDATE: "pending_delivery_update",
  CUSTOMER_NOTIFICATION: "customer_notification",
  DEAD_STOCK_DIGEST: "dead_stock_digest",
  SUBSCRIPTION_ALERT: "subscription_alert",
  TEST_MESSAGE: "test_message",
  INBOUND_MESSAGE: "inbound_message",
};

// Financial Reports
export const ReportKindEnum = {
  SALES: "sales",
  PURCHASES: "purchases",
  PROFIT: "profit",
  EXPENSES: "expenses",
  INVENTORY_VALUATION: "inventory_valuation",
  HANDOVERS: "handovers",
  RETURNS: "returns",
  BRANCH_COMPARISON: "branch_comparison",
  STAFF_PERFORMANCE: "staff_performance",
  DELIVERY_PERFORMANCE: "delivery_performance",
  SUPPLIER_LEDGER: "supplier_ledger",
  ATTENDANCE: "attendance",
};
