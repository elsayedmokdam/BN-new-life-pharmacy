/**
 * Idempotent migration script: populates `stock_forecasts` for all active
 * pharmacy owners and synchronizes `pharmacy_stock.stockStatus` with the new
 * predictive alert engine (without sending spam notifications during backfill).
 *
 * Usage: node ./src/DB/seed/migrate-stock-forecasts.js
 */
import { connectDB, disconnectDB, syncIndexes } from "../connection.db.js";
import { RoleEnum, UserStatusEnum } from "../../common/enum/index.js";
import { UserModel } from "../models/index.js";
import { recalculateForecastsForOwner } from "../../modules/inventory/forecasting.service.js";

const run = async () => {
  await connectDB();
  await syncIndexes();

  const owners = await UserModel.find({
    role: RoleEnum.OWNER,
    status: UserStatusEnum.ACTIVE,
  })
    .select("_id fullName")
    .lean();

  let totalUpdated = 0;
  for (const owner of owners) {
    const res = await recalculateForecastsForOwner(owner._id, {
      notify: false,
    });
    totalUpdated += res.updated;
    console.log(
      `[migrate-stock-forecasts] Owner ${owner.fullName} (${owner._id}): ${res.updated} forecasts computed`,
    );
  }

  console.log(
    `[migrate-stock-forecasts] Done: ${owners.length} owners, ${totalUpdated} stock forecasts initialized.`,
  );
  await disconnectDB();
};

run().catch(async (err) => {
  console.error("[migrate-stock-forecasts] Failed:", err);
  await disconnectDB().catch(() => {});
  process.exit(1);
});
