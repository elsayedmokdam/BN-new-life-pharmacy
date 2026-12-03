import { LanguageEnum } from "../common/enum/index.js";
import { BadRequestException } from "../common/exceptions/index.js";

export const validationMiddleware = (schema) => (req, res, next) => {
  const lang =
    Number(req.headers["accept-language"]) === 1
      ? LanguageEnum.AR
      : LanguageEnum.EN;
  const result = schema(lang).safeParse({
    body: req.body ?? {},
    headers: req.headers,
    query: req.query,
    params: req.params,
  });

  if (!result.success) {
    throw BadRequestException({
      message: "Validation Error",
      issues: result.error.issues.map((i) => i.message),
    });
  }
  req.validated = result.data;
  next();
};
