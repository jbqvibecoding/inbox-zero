import useSWR from "swr";
import type { GetStopAskingSuggestionsResponse } from "@/app/api/user/approvals/suggestions/route";
import { useAccount } from "@/providers/EmailAccountProvider";
import { getAccountScopedKey } from "@/utils/swr";

export function useStopAskingSuggestions() {
  const { emailAccountId } = useAccount();
  return useSWR<GetStopAskingSuggestionsResponse>(
    getAccountScopedKey("/api/user/approvals/suggestions", emailAccountId),
  );
}
