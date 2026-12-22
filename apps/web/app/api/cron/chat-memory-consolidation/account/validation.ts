import { z } from "zod";

export const chatMemoryConsolidationAccountBody = z.object({
  emailAccountId: z.string(),
});

export type ChatMemoryConsolidationAccountBody = z.infer<
  typeof chatMemoryConsolidationAccountBody
>;
