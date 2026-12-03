export const AppException = ({
  message = "Internal Server Error",
  options = { cause: { status: 500 } },
} = {}) => {
  throw new Error(message, options);
};

const make =
  (status, defaultMessage) =>
  ({ message = defaultMessage, issues = {} } = {}) =>
    AppException({ message, options: { cause: { status, issues } } });

export const BadRequestException = make(400, "Bad Request");
export const UnauthorizedException = make(401, "Unauthorized");
export const ForbiddenException = make(403, "Forbidden");
export const NotFoundException = make(404, "Not Found");
export const ConflictException = make(409, "Conflict");
export const TooManyRequestsException = make(429, "Too Many Requests");
// Backwards-compatible alias
export const TooManyRequsetException = TooManyRequestsException;
