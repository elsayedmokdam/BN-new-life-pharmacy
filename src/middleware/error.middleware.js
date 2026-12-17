import { NODE_ENV } from "../config.js";

export const globalErrorHandler = (err, req, res, next) => {
  let status = err.cause?.status || 500;
  let message = err.message || "Internal Server Error";

  // malformed JSON body / payload too large
  if (err.type === "entity.parse.failed")
    ((status = 400), (message = "Invalid JSON body"));
  if (err.type === "entity.too.large")
    ((status = 413), (message = "Payload too large"));
  if (err.code === 11000) ((status = 409), (message = "Duplicate value"));
  if (err.name === "CastError")
    ((status = 400), (message = "Invalid id format"));

  // Never leak internals for unexpected (5xx) errors
  if (status >= 500) {
    console.error(
      JSON.stringify({
        level: "error",
        event: "unhandled_http_error",
        requestId: req.requestId || null,
        method: req.method,
        path: req.originalUrl?.split("?")[0],
        status,
        errorName: err.name || "Error",
        errorMessage: err.message,
        role: req.user?.role || null,
        timestamp: new Date().toISOString(),
      }),
    );
    if (
      NODE_ENV === "production" &&
      err.cause?.code !== "OCR_PROVIDER_UNAVAILABLE"
    ) {
      message = "Internal Server Error";
    }
  }

  return res.status(status).json({
    message,
    status,
    code: err.cause?.code || undefined,
    details: err.cause?.details || undefined,
    requestId: req.requestId || undefined,
    issues:
      err.cause?.issues && Object.keys(err.cause.issues).length
        ? err.cause.issues
        : undefined,
    stack: NODE_ENV === "development" && status >= 500 ? err.stack : undefined,
  });
};
