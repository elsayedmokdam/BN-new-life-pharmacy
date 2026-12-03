export const successResponse = ({
  res,
  data = undefined,
  message = "Success",
  status = 200,
} = {}) => res.status(status).json({ message, status, data });
