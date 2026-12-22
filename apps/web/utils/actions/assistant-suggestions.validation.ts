import { z } from "zod";
import { ActionType } from "@/generated/prisma/enums";

export const dismissAssistantSuggestionBody = z.discriminatedUnion("type", [
  z.object({ type: z.literal("rule-corrections"), ruleId: z.string().min(1) }),
  z.object({
    type: z.literal("stop-asking"),
    ruleId: z.string().min(1),
    actionType: z.nativeEnum(ActionType),
  }),
  z.object({ type: z.literal("follow-up-reminders") }),
  z.object({ type: z.literal("rarely-read-senders") }),
  z.object({ type: z.literal("morning-briefing") }),
]);
export type DismissAssistantSuggestionBody = z.infer<
  typeof dismissAssistantSuggestionBody
>;
