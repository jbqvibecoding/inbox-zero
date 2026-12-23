import useSWR from "swr";
import type { GetChatsResponse } from "@/app/api/chats/route";
import { useAccount } from "@/providers/EmailAccountProvider";
import { getAccountScopedKey } from "@/utils/swr";

export function useChats(shouldFetch: boolean) {
  const { emailAccountId } = useAccount();
  return useSWR<GetChatsResponse>(
    shouldFetch ? getAccountScopedKey("/api/chats", emailAccountId) : null,
  );
}
