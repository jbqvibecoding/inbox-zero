"use server";

import { AssistantPatternSuggestionStatus } from "@/generated/prisma/enums";
import {
  decidePatternSuggestionBody,
  dismissAssistantSuggestionBody,
} from "@/utils/actions/assistant-suggestions.validation";
import { actionClient } from "@/utils/actions/safe-action";
import { getSuggestionDismissalKey } from "@/utils/assistant-suggestions/dismissals";
import prisma from "@/utils/prisma";

export const dismissAssistantSuggestionAction = actionClient
  .metadata({ name: "dismissAssistantSuggestion" })
  .inputSchema(dismissAssistantSuggestionBody)
  .action(async ({ ctx: { emailAccountId }, parsedInput }) => {
    const key = getSuggestionDismissalKey(parsedInput);
    await prisma.assistantSuggestionDismissal.upsert({
      where: { emailAccountId_key: { emailAccountId, key } },
      create: { emailAccountId, key },
      update: { dismissedAt: new Date() },
    });
  });

// A stale card, already replaced by the weekly look, matches nothing, which
// is fine: "Set it up" still starts the chat.
export const decidePatternSuggestionAction = actionClient
  .metadata({ name: "decidePatternSuggestion" })
  .inputSchema(decidePatternSuggestionBody)
  .action(
    async ({ ctx: { emailAccountId }, parsedInput: { id, decision } }) => {
      await prisma.assistantPatternSuggestion.updateMany({
        where: {
          id,
          emailAccountId,
          status: AssistantPatternSuggestionStatus.PENDING,
        },
        data: { status: decision, decidedAt: new Date() },
      });
    },
  );
