import crypto from "node:crypto";

/**
 * Pure random unique customer code allocator:
 * - Primary tier: random 3-digit codes ("100"–"999", 900 slots per tenant).
 * - Overflow tier: when all 900 3-digit codes are occupied for a tenant,
 *   automatically switches to random 4-digit codes ("1000"–"9999", 9,000 slots).
 */
export const pickAvailableCustomerCode = (usedCodesSet = new Set()) => {
  const used = usedCodesSet instanceof Set ? usedCodesSet : new Set(usedCodesSet);

  // Fast random probes in 3-digit range [100..999]
  for (let i = 0; i < 12; i++) {
    const candidate = String(crypto.randomInt(100, 1000));
    if (!used.has(candidate)) {
      return { code: candidate, tier: "3digit" };
    }
  }

  // Deterministic scan of remaining 3-digit pool (handles high occupancy cleanly)
  const free3 = [];
  for (let n = 100; n <= 999; n++) {
    const s = String(n);
    if (!used.has(s)) free3.push(s);
  }
  if (free3.length > 0) {
    const idx = crypto.randomInt(0, free3.length);
    return { code: free3[idx], tier: "3digit" };
  }

  // Graceful overflow to 4-digit pool [1000..9999]
  for (let i = 0; i < 24; i++) {
    const candidate = String(crypto.randomInt(1000, 10000));
    if (!used.has(candidate)) {
      return { code: candidate, tier: "overflow_4digit" };
    }
  }

  const free4 = [];
  for (let n = 1000; n <= 9999; n++) {
    const s = String(n);
    if (!used.has(s)) free4.push(s);
  }
  if (free4.length > 0) {
    const idx = crypto.randomInt(0, free4.length);
    return { code: free4[idx], tier: "overflow_4digit" };
  }

  throw new Error("All 3-digit and 4-digit customer codes are exhausted for this tenant");
};
