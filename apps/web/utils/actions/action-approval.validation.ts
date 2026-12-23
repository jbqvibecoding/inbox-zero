import { z } from "zod";
import { ActionType } from "@/generated/prisma/enums";

export const decideActionApprovalBody = z.object({
  executedActionId: z.string().min(1),
});

export const stopAskingForApprovalBody = z.object({
  ruleId: z.string().min(1),
  actionType: z.nativeEnum(ActionType),
  integrationName: z.string().nullish(),
});
