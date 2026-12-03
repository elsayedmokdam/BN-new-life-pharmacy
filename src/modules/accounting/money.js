// Decimal-safe integer arithmetic helpers (minor units: 1 EGP = 100 piasters).
// Zero floating-point arithmetic is used for financial or costing calculations.

export const isMinor = (v) => Number.isSafeInteger(v);

/** amount * rateBps / 10000, rounded half-up using BigInt. */
export const percentOf = (amountMinor, rateBps) => {
  if (
    !isMinor(amountMinor) ||
    !isMinor(rateBps) ||
    amountMinor < 0 ||
    rateBps < 0
  ) {
    throw new RangeError("percentOf expects non-negative safe integers");
  }
  return Number((BigInt(amountMinor) * BigInt(rateBps) + 5000n) / 10000n);
};

/** Exact half-up integer division numerator / denominator for non-negative integers. */
export const divRoundHalfUp = (numerator, denominator) => {
  if (
    !Number.isSafeInteger(numerator) ||
    !Number.isSafeInteger(denominator) ||
    numerator < 0 ||
    denominator <= 0
  ) {
    throw new RangeError("divRoundHalfUp expects non-negative numerator and positive denominator");
  }
  const n = BigInt(numerator);
  const d = BigInt(denominator);
  return Number((n + d / 2n) / d);
};

export const formatMinor = (minor) => {
  const neg = minor < 0;
  const abs = Math.abs(minor ?? 0);
  const s = `${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
  return neg ? `-${s}` : s;
};

export const formatMoneyComma = (minor) => {
  const neg = minor < 0;
  const abs = Math.abs(minor ?? 0);
  const whole = String(Math.trunc(abs / 100)).replace(
    /\B(?=(\d{3})+(?!\d))/g,
    ",",
  );
  return `${neg ? "-" : ""}${whole}.${String(abs % 100).padStart(2, "0")}`;
};

export const sum = (values) => values.reduce((a, b) => a + b, 0);
