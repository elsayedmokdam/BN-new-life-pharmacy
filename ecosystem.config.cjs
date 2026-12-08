/**
 * PM2 Production Ecosystem Configuration — New Life Pharmacy
 *
 * Architecture Note:
 * - Single-node VPS default runs 1 API instance with SCHEDULER_ENABLED=true so
 *   in-memory rate limits, SSE streams, and scheduled jobs remain predictable.
 * - If scaling horizontally across multiple CPU workers or servers, set
 *   `instances > 1` on `newlife-api` with `SCHEDULER_ENABLED: "false"` and run
 *   a dedicated 1-instance worker or keep `newlife-scheduler` enabled on a single node,
 *   and back express-rate-limit with Redis.
 */
module.exports = {
  apps: [
    {
      name: "newlife-api",
      cwd: "/var/www/newlife-pharmacy/backend",
      script: "./src/main.js",
      exec_mode: "fork",
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: "900M",
      kill_timeout: 12000,
      listen_timeout: 10000,
      env_production: {
        NODE_ENV: "production",
        PORT: 3000,
        SCHEDULER_ENABLED: "true",
      },
      error_file: "/var/log/newlife-pharmacy/api-error.log",
      out_file: "/var/log/newlife-pharmacy/api-out.log",
      merge_logs: true,
      time: true,
    },
    {
      name: "newlife-web",
      cwd: "/var/www/newlife-pharmacy/frontend",
      script: "node_modules/next/dist/bin/next",
      args: "start -H 127.0.0.1 -p 3001",
      exec_mode: "fork",
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: "900M",
      kill_timeout: 10000,
      env_production: {
        NODE_ENV: "production",
        PORT: 3001,
      },
      error_file: "/var/log/newlife-pharmacy/web-error.log",
      out_file: "/var/log/newlife-pharmacy/web-out.log",
      merge_logs: true,
      time: true,
    },
  ],
};
