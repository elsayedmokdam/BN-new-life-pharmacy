import { RoleEnum } from "../../common/enum/index.js";
import { percentOf } from "../accounting/money.js";

/**
 * Pure server-side invoice discount calculation supporting both percentage (bps)
 * and fixed minor-unit amounts, plus legacy `invoiceDiscountMinor`.
 */
export const computeInvoiceDiscount = ({
  netAfterLineDiscountsMinor,
  invoiceDiscountType,
  invoiceDiscountValue,
  invoiceDiscountMinor = 0,
}) => {
  const base = Math.max(0, Math.trunc(netAfterLineDiscountsMinor || 0));

  if (invoiceDiscountType === "percent" && invoiceDiscountValue !== undefined) {
    const bps = Math.max(0, Math.min(10000, Math.trunc(invoiceDiscountValue)));
    return {
      invoiceDiscountType: "percent",
      invoiceDiscountValue: bps,
      invoiceDiscountAmountMinor: percentOf(base, bps),
    };
  }

  if (invoiceDiscountType === "amount" && invoiceDiscountValue !== undefined) {
    const amt = Math.max(0, Math.trunc(invoiceDiscountValue));
    return {
      invoiceDiscountType: "amount",
      invoiceDiscountValue: amt,
      invoiceDiscountAmountMinor: amt,
    };
  }

  const legacyAmt = Math.max(0, Math.trunc(invoiceDiscountMinor || 0));
  return {
    invoiceDiscountType: "amount",
    invoiceDiscountValue: legacyAmt,
    invoiceDiscountAmountMinor: legacyAmt,
  };
};

/**
 * Evaluates whether the acting user is directly authorized for `totalDiscountMinor`
 * on an invoice of `subtotalMinor`, or requires supervisor approval.
 */
export const evaluateDiscountAuthorization = ({
  user,
  totalDiscountMinor,
  subtotalMinor,
  defaultMaxDiscountBps = 1000,
}) => {
  if (totalDiscountMinor <= 0) {
    return {
      authorized: true,
      requiresSupervisor: false,
      maxAllowedMinor: subtotalMinor,
      effectiveBps: 0,
    };
  }

  const effectiveBps =
    subtotalMinor > 0
      ? Math.round((totalDiscountMinor * 10000) / subtotalMinor)
      : 10000;

  if (user?.role === RoleEnum.OWNER) {
    return {
      authorized: true,
      requiresSupervisor: false,
      maxAllowedMinor: subtotalMinor,
      effectiveBps,
    };
  }

  if (!user?.permissions?.canApplyDiscounts) {
    return {
      authorized: false,
      requiresSupervisor: true,
      maxAllowedMinor: 0,
      effectiveBps,
    };
  }

  const staffMaxBps = user.permissions.maxDiscountBps ?? 0;
  const effectiveCapBps =
    defaultMaxDiscountBps > 0
      ? Math.min(staffMaxBps, defaultMaxDiscountBps)
      : staffMaxBps;
  const maxAllowedMinor = percentOf(subtotalMinor, effectiveCapBps);

  if (totalDiscountMinor <= maxAllowedMinor) {
    return {
      authorized: true,
      requiresSupervisor: false,
      maxAllowedMinor,
      effectiveBps,
    };
  }

  return {
    authorized: false,
    requiresSupervisor: true,
    maxAllowedMinor,
    effectiveBps,
  };
};
