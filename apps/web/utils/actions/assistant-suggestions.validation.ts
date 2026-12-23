import { z } from "zod";
import {
  ActionType,
  AssistantPatternSuggestionStatus,
} from "@/generated/prisma/enums";

export const dismissAssistantSuggestionBody = z.discriminatedUnion("type", [
  z.object({ type: z.literal("rule-corrections"), ruleId: z.string().min(1) }),
  z.object({
    type: z.literal("stop-asking"),
    ruleId: z.string().min(1),
    actionType: z.nativeEnum(ActionType),
    integrationName: z.string().nullish(),
  }),
  z.object({ type: z.literal("follow-up-reminders") }),
  z.object({ type: z.literal("rarely-read-senders") }),
  z.object({ type: z.literal("morning-briefing") }),
]);
export type DismissAssistantSuggestionBody = z.infer<
  typeof dismissAssistantSuggestionBody
>;

export const decidePatternSuggestionBody = z.object({
  id: z.string().min(1),
  decision: z.enum([
    AssistantPatternSuggestionStatus.ACCEPTED,
    AssistantPatternSuggestionStatus.DISMISSED,
  ]),
});
