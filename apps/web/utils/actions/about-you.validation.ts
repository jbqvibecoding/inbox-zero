import { z } from "zod";

export const memoryIdBody = z.object({ id: z.string().min(1) });

export const updateChatMemoryBody = z.object({
  id: z.string().min(1),
  content: z
    .string()
    .trim()
    .min(1, "Memory can't be empty")
    .max(1000, "Keep memories under 1,000 characters"),
});
export type UpdateChatMemoryBody = z.infer<typeof updateChatMemoryBody>;

export const updateReplyMemoryBody = z.object({
  id: z.string().min(1),
  content: z
    .string()
    .trim()
    .min(1, "Memory can't be empty")
    .max(400, "Keep memories under 400 characters"),
});
export type UpdateReplyMemoryBody = z.infer<typeof updateReplyMemoryBody>;
