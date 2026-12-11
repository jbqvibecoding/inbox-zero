import useSWR from "swr";
import type { GetApprovalsResponse } from "@/app/api/user/approvals/route";
import { useAccount } from "@/providers/EmailAccountProvider";
import { getAccountScopedKey } from "@/utils/swr";

export function usePendingApprovals() {
  const { emailAccountId } = useAccount();
  return useSWR<GetApprovalsResponse>(
    getAccountScopedKey("/api/user/approvals", emailAccountId),
    { refreshInterval: 60_000 },
  );
}
