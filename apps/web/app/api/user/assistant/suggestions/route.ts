import { NextResponse } from "next/server";
import { getAssistantSuggestions } from "@/utils/assistant-suggestions/get-assistant-suggestions";
import type { Logger } from "@/utils/logger";
import { withEmailAccount } from "@/utils/middleware";

export type GetAssistantSuggestionsResponse = Awaited<
  ReturnType<typeof getData>
>;

export const GET = withEmailAccount(
  "user/assistant/suggestions",
  async (request) => {
    const { emailAccountId, userId } = request.auth;
    const result = await getData({
      emailAccountId,
      userId,
      logger: request.logger,
    });
    return NextResponse.json(result);
  },
);

async function getData({
  emailAccountId,
  userId,
  logger,
}: {
  emailAccountId: string;
  userId: string;
  logger: Logger;
}) {
  const suggestions = await getAssistantSuggestions({
    emailAccountId,
    userId,
    logger,
  });
  return { suggestions };
}
