import dns from "node:dns";
dns.setServers(["8.8.8.8", "1.1.1.1"]);

import { PORT, SCHEDULER_ENABLED, assertConfig } from "./config.js";
import { createApp } from "./app.js";
import { connectDB, syncIndexes } from "./DB/connection.db.js";
import { getPlatformSettings } from "./modules/settings/settings.service.js";
import {
  registerFastScheduledTask,
  startScheduler,
} from "./common/services/scheduler.service.js";
import { checkLateShiftAttendance } from "./modules/shift/attendance.service.js";

const bootstrap = async () => {
  assertConfig();
  await connectDB();
  await syncIndexes();
  await getPlatformSettings();
  registerFastScheduledTask(checkLateShiftAttendance);
  if (SCHEDULER_ENABLED) startScheduler();
  createApp().listen(PORT, () =>
    console.log(`Server is running on port ${PORT} 🚀`),
  );
};

bootstrap().catch((e) => {
  console.error("Failed to start:", e.message);
  process.exit(1);
});
