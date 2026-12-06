import crypto from "node:crypto";
import { NODE_ENV } from "../config.js";

const SAFE_REQUEST_ID_RE = /^[a-zA-Z0-9._-]{8,64}$/;
const SLOW_REQUEST_THRESHOLD_MS = 1500;

/**
 * Attaches a safe correlation ID (`req.requestId` & `X-Request-Id` response header)
 * and logs slow requests as structured JSON without exposing sensitive headers/bodies.
 */
export const requestIdMiddleware = (req, res, next) => {
  const incoming = req.headers["x-request-id"];
  const requestId =
    typeof incoming === "string" && SAFE_REQUEST_ID_RE.test(incoming)
      ? incoming
      : crypto.randomUUID();

  req.requestId = requestId;
  res.setHeader("X-Request-Id", requestId);

  const startedAt = Date.now();
  res.on("finish", () => {
    const durationMs = Date.now() - startedAt;
    if (NODE_ENV !== "test" && durationMs >= SLOW_REQUEST_THRESHOLD_MS) {
      console.warn(
        JSON.stringify({
          level: "warn",
          event: "slow_http_request",
          requestId,
          method: req.method,
          path: req.originalUrl?.split("?")[0],
          status: res.statusCode,
          durationMs,
          role: req.user?.role || null,
          timestamp: new Date().toISOString(),
        }),
      );
    }
  });

  next();
};
