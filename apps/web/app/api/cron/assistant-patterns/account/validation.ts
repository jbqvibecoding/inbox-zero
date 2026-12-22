import { z } from "zod";

export const assistantPatternsAccountBody = z.object({
  emailAccountId: z.string(),
});

export type AssistantPatternsAccountBody = z.infer<
  typeof assistantPatternsAccountBody
>;
