"use server";

import { dismissAssistantSuggestionBody } from "@/utils/actions/assistant-suggestions.validation";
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
