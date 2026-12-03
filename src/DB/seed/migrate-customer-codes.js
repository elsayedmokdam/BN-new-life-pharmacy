/**
 * Safe idempotent migration script to backfill unique 3-digit (or 4-digit overflow)
 * `customerCode` values on any existing customers missing one.
 */
import { connectDB, disconnectDB } from "../connection.db.js";
import { CustomerModel } from "../models/index.js";
import { allocateCustomerCodeForTenant } from "../../modules/customer/customer.service.js";

const run = async () => {
  await connectDB();
  try {
    await CustomerModel.syncIndexes();
    const missing = await CustomerModel.find({
      $or: [{ customerCode: null }, { customerCode: { $exists: false } }, { customerCode: "" }],
    });
    let updated = 0;
    for (const cust of missing) {
      const { code, tier } = await allocateCustomerCodeForTenant(cust.ownerId);
      cust.customerCode = code;
      cust.codeTier = tier;
      await cust.save();
      updated++;
    }
    console.log(`Customer code migration complete: updated ${updated} customer(s).`);
  } finally {
    await disconnectDB();
  }
};

run().catch((err) => {
  console.error("Customer code migration failed:", err);
  process.exit(1);
});
