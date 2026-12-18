import { z } from "zod";
import { generalValidationFields as f } from "../../common/validation.js";

export const aiAssistantChatSchema = (lang) =>
  z.object({
    body: z.strictObject({
      conversationId: f.optionalId(lang),
      message: z
        .string()
        .trim()
        .min(1, "Message is required")
        .max(2000, "Message must be at most 2000 characters"),
      branchId: f.optionalId(lang),
      language: z.enum(["ar", "en"]).optional(),
    }),
    headers: f.header(),
  });

export const listAiConversationsSchema = () =>
  z.object({
    query: z.strictObject({
      ...f.pagination,
    }),
    headers: f.header(),
  });
