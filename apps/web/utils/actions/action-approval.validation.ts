import { z } from "zod";

export const decideActionApprovalBody = z.object({
  executedActionId: z.string().min(1),
});
