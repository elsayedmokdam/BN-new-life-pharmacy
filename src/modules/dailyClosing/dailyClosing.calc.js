import {
  DiscrepancyStatusEnum,
  PaymentMethodEnum,
} from "../../common/enum/index.js";

/**
 * Pure daily payment summary & physical cash drawer reconciliation calculator.
 * CRITICAL INVARIANTS:
 * 1. Wallet, Bank Transfer, and Visa payments NEVER affect `expectedCashMinor`.
 * 2. Unpaid invoice amounts transferred to customer accounts are NOT counted as received revenue.
 * 3. Expected Cash = Opening Cash + Cash Sales + Cash Customer Collections + Cash Deposits
 *                    - Cash Refunds - Cash Expenses - Cash Withdrawals.
 */
export const computeDailyClosingSummary = ({
  openingCashMinor = 0,
  payments = [],
  totalSalesInvoicedMinor = 0,
  mixedSalesCount = 0,
  mixedSalesTotalMinor = 0,
  unpaidTransferredToCustomerMinor = 0,
  customerCreditAppliedMinor = 0,
  cashExpensesMinor = 0,
  cashDepositsMinor = 0,
  cashWithdrawalsMinor = 0,
  actualCashMinor = 0,
}) => {
  const sales = { cash: 0, wallet: 0, bank_transfer: 0, visa: 0 };
  const collections = { cash: 0, wallet: 0, bank_transfer: 0, visa: 0 };
  const refunds = { cash: 0, wallet: 0, bank_transfer: 0, visa: 0 };

  for (const p of payments) {
    const m = p.paymentMethod;
    const amt = Math.max(0, Math.trunc(p.amountMinor || 0));
    if (!Object.prototype.hasOwnProperty.call(sales, m)) continue;
    if (p.kind === "sale") sales[m] += amt;
    else if (
      p.kind === "customer_collection" ||
      p.kind === "delivery_collection"
    )
      collections[m] += amt;
    else if (
      p.kind === "refund" ||
      p.kind === "delivery_collection_reversal"
    )
      refunds[m] += amt;
  }

  const netCashMinor = sales.cash + collections.cash - refunds.cash;
  const netWalletMinor = sales.wallet + collections.wallet - refunds.wallet;
  const netBankTransferMinor =
    sales.bank_transfer + collections.bank_transfer - refunds.bank_transfer;
  const netVisaMinor = sales.visa + collections.visa - refunds.visa;

  const totalReceivedSalesMinor =
    sales.cash + sales.wallet + sales.bank_transfer + sales.visa;
  const totalCollectionsMinor =
    collections.cash +
    collections.wallet +
    collections.bank_transfer +
    collections.visa;
  const totalRefundsMinor =
    refunds.cash + refunds.wallet + refunds.bank_transfer + refunds.visa;

  // Received revenue only (excludes unpaid amounts transferred to customer debt!)
  const netDailyRevenueMinor =
    totalReceivedSalesMinor + totalCollectionsMinor - totalRefundsMinor;

  // Physical cash drawer calculation (STRICTLY CASH ONLY)
  const expectedCashMinor =
    Math.trunc(openingCashMinor || 0) +
    sales[PaymentMethodEnum.CASH] +
    collections[PaymentMethodEnum.CASH] +
    Math.trunc(cashDepositsMinor || 0) -
    refunds[PaymentMethodEnum.CASH] -
    Math.trunc(cashExpensesMinor || 0) -
    Math.trunc(cashWithdrawalsMinor || 0);

  const actual = Math.max(0, Math.trunc(actualCashMinor || 0));
  const differenceMinor = actual - expectedCashMinor;
  const discrepancyStatus =
    differenceMinor === 0
      ? DiscrepancyStatusEnum.BALANCED
      : differenceMinor > 0
        ? DiscrepancyStatusEnum.SURPLUS
        : DiscrepancyStatusEnum.SHORTAGE;

  return {
    openingCashMinor: Math.trunc(openingCashMinor || 0),
    cashSalesMinor: sales.cash,
    walletSalesMinor: sales.wallet,
    bankTransferSalesMinor: sales.bank_transfer,
    visaSalesMinor: sales.visa,
    mixedSalesCount,
    mixedSalesTotalMinor,
    cashCollectionsMinor: collections.cash,
    walletCollectionsMinor: collections.wallet,
    bankTransferCollectionsMinor: collections.bank_transfer,
    visaCollectionsMinor: collections.visa,
    cashRefundsMinor: refunds.cash,
    walletRefundsMinor: refunds.wallet,
    bankTransferRefundsMinor: refunds.bank_transfer,
    visaRefundsMinor: refunds.visa,
    netCashMinor,
    netWalletMinor,
    netBankTransferMinor,
    netVisaMinor,
    totalSalesInvoicedMinor,
    totalReceivedSalesMinor,
    totalCollectionsMinor,
    totalRefundsMinor,
    netDailyRevenueMinor,
    unpaidTransferredToCustomerMinor,
    customerCreditAppliedMinor,
    cashExpensesMinor: Math.trunc(cashExpensesMinor || 0),
    cashDepositsMinor: Math.trunc(cashDepositsMinor || 0),
    cashWithdrawalsMinor: Math.trunc(cashWithdrawalsMinor || 0),
    expectedCashMinor,
    actualCashMinor: actual,
    differenceMinor,
    discrepancyStatus,
  };
};
