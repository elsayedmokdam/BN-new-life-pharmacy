import dns from "node:dns";
dns.setServers(["8.8.8.8", "1.1.1.1"]);

if (process.env.CUSTOM_DNS_SERVERS) {
  const servers = process.env.CUSTOM_DNS_SERVERS.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (servers.length) dns.setServers(servers);
}

import { PORT, SCHEDULER_ENABLED, assertConfig } from "./config.js";
import { createApp } from "./app.js";
import { connectDB, disconnectDB, syncIndexes } from "./DB/connection.db.js";
import { getPlatformSettings } from "./modules/settings/settings.service.js";
import {
  registerFastScheduledTask,
  startScheduler,
  stopScheduler,
} from "./common/services/scheduler.service.js";
import { checkLateShiftAttendance } from "./modules/shift/attendance.service.js";

let server = null;
let shuttingDown = false;

const gracefulShutdown = async (signal) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(
    JSON.stringify({
      level: "info",
      event: "server_shutdown_started",
      signal,
      timestamp: new Date().toISOString(),
    }),
  );
  try {
    stopScheduler();
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await disconnectDB();
    process.exit(0);
  } catch (err) {
    console.error("Error during graceful shutdown:", err?.message || err);
    process.exit(1);
  }
};

process.on("SIGTERM", () => void gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => void gracefulShutdown("SIGINT"));
process.on("unhandledRejection", (reason) => {
  console.error(
    JSON.stringify({
      level: "error",
      event: "unhandled_promise_rejection",
      message: reason instanceof Error ? reason.message : String(reason),
      timestamp: new Date().toISOString(),
    }),
  );
});
process.on("uncaughtException", (err) => {
  console.error(
    JSON.stringify({
      level: "fatal",
      event: "uncaught_exception",
      message: err?.message || String(err),
      timestamp: new Date().toISOString(),
    }),
  );
  void gracefulShutdown("uncaughtException");
});

const bootstrap = async () => {
  assertConfig();
  await connectDB();
  await syncIndexes();
  await getPlatformSettings();
  registerFastScheduledTask(checkLateShiftAttendance);
  if (SCHEDULER_ENABLED) startScheduler();
  server = createApp().listen(PORT, () =>
    console.log(`Server is running on port ${PORT} 🚀`),
  );
};

bootstrap().catch((e) => {
  console.error("Failed to start:", e.message);
  process.exit(1);
});
