import { NextResponse } from "next/server";
import { withEmailAccount } from "@/utils/middleware";
import { getStopAskingSuggestions } from "@/utils/action-approval.server";

export type GetStopAskingSuggestionsResponse = Awaited<
  ReturnType<typeof getData>
>;

// Kept apart from the approvals list, which the nav count polls every minute.
export const GET = withEmailAccount(
  "user/approvals/suggestions",
  async (request) => {
    const result = await getData({
      emailAccountId: request.auth.emailAccountId,
    });
    return NextResponse.json(result);
  },
);

async function getData({ emailAccountId }: { emailAccountId: string }) {
  const suggestions = await getStopAskingSuggestions({ emailAccountId });
  return { suggestions };
}
