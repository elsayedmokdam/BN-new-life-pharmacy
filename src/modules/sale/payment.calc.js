import {
  PaymentMethodEnum,
  SalePaymentStatusEnum,
  SalePaymentSummaryEnum,
} from "../../common/enum/index.js";
import { BadRequestException } from "../../common/exceptions/index.js";

const VALID_METHODS = new Set(Object.values(PaymentMethodEnum));

/**
 * Pure server-side settlement calculator for Sales Invoices supporting:
 * - Single method: cash | wallet | bank_transfer | visa
 * - Mixed/split payments (e.g. 500 Cash + 300 Wallet + 200 Visa)
 * - Customer credit application (+balance reduces payable amount)
 * - Partial payment -> remaining unpaid becomes customer debt (-balance)
 * - Overpayment -> either physical cash change returned OR transferred to customer credit (+balance)
 *
 * Sign convention for customer balance:
 *   + positive = credit with pharmacy
 *   0          = settled
 *   - negative = debt owed to pharmacy
 */
export const computeSaleSettlement = ({
  totalMinor,
  payments = [],
  legacyPaymentMethod = PaymentMethodEnum.CASH,
  legacyCashReceivedMinor,
  hasCustomer = false,
  customerBalanceMinor = 0,
  applyCustomerCredit = false,
  transferOverpaymentToCredit = false,
  allowPartialPayment = false,
}) => {
  const due = Math.max(0, Math.trunc(totalMinor || 0));

  // Normalize payment lines (supports both new `payments[]` and legacy `paymentMethod` + `cashReceivedMinor`)
  let normalizedPayments = [];
  let cashTenderedMinor = 0;

  if (Array.isArray(payments) && payments.length > 0) {
    for (const p of payments) {
      if (!VALID_METHODS.has(p.paymentMethod)) {
        throw BadRequestException({
          message: `Unsupported payment method: ${p.paymentMethod}`,
        });
      }
      const amt = Math.trunc(p.amountMinor || 0);
      if (amt <= 0) {
        throw BadRequestException({
          message: "Each payment line amount must be greater than zero",
        });
      }
      if (p.paymentMethod === PaymentMethodEnum.CASH) {
        cashTenderedMinor += amt;
      }
      normalizedPayments.push({
        paymentMethod: p.paymentMethod,
        amountMinor: amt,
        referenceNumber: p.referenceNumber?.trim() || null,
      });
    }
  } else if (
    legacyCashReceivedMinor !== undefined &&
    legacyCashReceivedMinor > 0 &&
    !allowPartialPayment &&
    !applyCustomerCredit
  ) {
    const method = VALID_METHODS.has(legacyPaymentMethod)
      ? legacyPaymentMethod
      : PaymentMethodEnum.CASH;
    cashTenderedMinor =
      method === PaymentMethodEnum.CASH ? Math.trunc(legacyCashReceivedMinor) : 0;
    normalizedPayments.push({
      paymentMethod: method,
      amountMinor: Math.trunc(legacyCashReceivedMinor),
      referenceNumber: null,
    });
  } else if (
    legacyCashReceivedMinor !== undefined &&
    legacyCashReceivedMinor > 0
  ) {
    const method = VALID_METHODS.has(legacyPaymentMethod)
      ? legacyPaymentMethod
      : PaymentMethodEnum.CASH;
    cashTenderedMinor =
      method === PaymentMethodEnum.CASH ? Math.trunc(legacyCashReceivedMinor) : 0;
    normalizedPayments.push({
      paymentMethod: method,
      amountMinor: Math.trunc(legacyCashReceivedMinor),
      referenceNumber: null,
    });
  }

  // 1. Apply available positive customer credit if requested
  let creditAppliedMinor = 0;
  if (applyCustomerCredit) {
    if (!hasCustomer) {
      throw BadRequestException({
        message: "A customer must be linked to apply customer account credit",
      });
    }
    const availableCredit = Math.max(0, Math.trunc(customerBalanceMinor || 0));
    creditAppliedMinor = Math.min(due, availableCredit);
  }

  const dueAfterCredit = due - creditAppliedMinor;
  const totalTenderedMinor = normalizedPayments.reduce(
    (sum, p) => sum + p.amountMinor,
    0,
  );

  let paidMinor = 0;
  let unpaidMinor = 0;
  let changeReturnedMinor = 0;
  let overpaymentCreditMinor = 0;
  let recordedPayments = [];

  if (totalTenderedMinor < dueAfterCredit) {
    // Partial or unpaid invoice
    if (!allowPartialPayment) {
      throw BadRequestException({
        message: "Payment received is less than the total amount due",
      });
    }
    if (!hasCustomer) {
      throw BadRequestException({
        message:
          "A customer must be linked to record partial or unpaid balances on account",
      });
    }
    paidMinor = totalTenderedMinor;
    unpaidMinor = dueAfterCredit - totalTenderedMinor;
    recordedPayments = normalizedPayments;
  } else if (totalTenderedMinor === dueAfterCredit) {
    paidMinor = totalTenderedMinor;
    recordedPayments = normalizedPayments;
  } else {
    // Overpayment: either transfer excess to customer credit OR return physical cash change
    const excessMinor = totalTenderedMinor - dueAfterCredit;
    if (transferOverpaymentToCredit) {
      if (!hasCustomer) {
        throw BadRequestException({
          message:
            "A customer must be linked to store overpayment as customer credit",
        });
      }
      paidMinor = dueAfterCredit;
      overpaymentCreditMinor = excessMinor;
      recordedPayments = normalizedPayments;
    } else {
      // Physical change can only be returned from cash tender
      if (excessMinor > cashTenderedMinor) {
        throw BadRequestException({
          message:
            "Non-cash payments cannot exceed the invoice due amount unless overpayment is transferred to customer credit",
        });
      }
      paidMinor = dueAfterCredit;
      changeReturnedMinor = excessMinor;
      // Record net cash kept in drawer (tendered cash minus change returned)
      let changeLeft = excessMinor;
      for (const p of normalizedPayments) {
        if (p.paymentMethod === PaymentMethodEnum.CASH && changeLeft > 0) {
          const deduct = Math.min(p.amountMinor, changeLeft);
          const kept = p.amountMinor - deduct;
          changeLeft -= deduct;
          if (kept > 0) {
            recordedPayments.push({ ...p, amountMinor: kept });
          }
        } else {
          recordedPayments.push(p);
        }
      }
    }
  }

  // Merge duplicate payment methods in recordedPayments cleanly for ledger summary
  const mergedMap = new Map();
  for (const p of recordedPayments) {
    const prev = mergedMap.get(p.paymentMethod);
    if (prev) {
      prev.amountMinor += p.amountMinor;
    } else {
      mergedMap.set(p.paymentMethod, { ...p });
    }
  }
  const finalPayments = [...mergedMap.values()];

  // Determine summary paymentMethod label
  let paymentSummaryMethod = SalePaymentSummaryEnum.CASH;
  if (finalPayments.length > 1) {
    paymentSummaryMethod = SalePaymentSummaryEnum.MIXED;
  } else if (finalPayments.length === 1) {
    paymentSummaryMethod = finalPayments[0].paymentMethod;
  } else if (creditAppliedMinor > 0 && unpaidMinor === 0) {
    paymentSummaryMethod = SalePaymentSummaryEnum.CREDIT;
  } else {
    paymentSummaryMethod = SalePaymentSummaryEnum.UNPAID;
  }

  const paymentStatus =
    unpaidMinor === 0
      ? SalePaymentStatusEnum.PAID
      : paidMinor > 0 || creditAppliedMinor > 0
        ? SalePaymentStatusEnum.PARTIAL
        : SalePaymentStatusEnum.UNPAID;

  // Net change to customer balance:
  // - creditAppliedMinor reduces +credit
  // - unpaidMinor creates -debt
  // + overpaymentCreditMinor adds +credit
  const ledgerDeltaMinor =
    overpaymentCreditMinor - creditAppliedMinor - unpaidMinor;
  const newCustomerBalanceMinor =
    Math.trunc(customerBalanceMinor || 0) + ledgerDeltaMinor;

  // Physical cash kept in drawer from this sale (includes overpayment if paid in cash!)
  const netCashInDrawerMinor = finalPayments
    .filter((p) => p.paymentMethod === PaymentMethodEnum.CASH)
    .reduce((sum, p) => sum + p.amountMinor, 0);

  return {
    paymentSummaryMethod,
    paymentStatus,
    recordedPayments: finalPayments,
    paidMinor,
    creditAppliedMinor,
    unpaidMinor,
    overpaymentCreditMinor,
    cashTenderedMinor,
    changeReturnedMinor,
    netCashInDrawerMinor,
    ledgerDeltaMinor,
    newCustomerBalanceMinor,
  };
};
