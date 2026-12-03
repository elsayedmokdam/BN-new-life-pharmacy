import { rateLimit } from "express-rate-limit";
import { RATE_LIMIT_ENABLED } from "../../config.js";

/** In-memory limiter. For several API instances plug a shared store (e.g. rate-limit-redis) in `options.store`. */
export const generateRateLimiter = ({
  ttl = 5,
  limit = 100,
  message = "Too Many Requests",
  options = {},
  enabled = RATE_LIMIT_ENABLED,
} = {}) => {
  if (!enabled) return (req, res, next) => next();
  return rateLimit({
    windowMs: 1000 * 60 * ttl,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    handler: (req, res) => res.status(429).json({ message, status: 429 }),
    ...options,
  });
};
