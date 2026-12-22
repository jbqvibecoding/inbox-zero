import useSWR from "swr";
import type { GetAssistantSuggestionsResponse } from "@/app/api/user/assistant/suggestions/route";
import { useAccount } from "@/providers/EmailAccountProvider";
import { getAccountScopedKey } from "@/utils/swr";

export function useAssistantSuggestions({ enabled }: { enabled: boolean }) {
  const { emailAccountId } = useAccount();
  return useSWR<GetAssistantSuggestionsResponse>(
    enabled
      ? getAccountScopedKey("/api/user/assistant/suggestions", emailAccountId)
      : null,
    // Cards change with new mail and decisions, not with window focus.
    { revalidateOnFocus: false },
  );
}
