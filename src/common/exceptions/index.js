export const AppException = ({
  message = "Internal Server Error",
  options = { cause: { status: 500 } },
} = {}) => {
  throw new Error(message, options);
};

const make =
  (status, defaultMessage) =>
  ({ message = defaultMessage, issues = {}, code = undefined, details = undefined } = {}) =>
    AppException({
      message,
      options: { cause: { status, issues, ...(code ? { code } : {}), ...(details ? { details } : {}) } },
    });

export const BadRequestException = make(400, "Bad Request");
export const UnauthorizedException = make(401, "Unauthorized");
export const ForbiddenException = make(403, "Forbidden");
export const NotFoundException = make(404, "Not Found");
export const ConflictException = make(409, "Conflict");
export const TooManyRequestsException = make(429, "Too Many Requests");
export const ServiceUnavailableException = make(503, "Service Unavailable");
// Backwards-compatible alias
export const TooManyRequsetException = TooManyRequestsException;
