import useSWR from "swr";
import type { GetAssistantEmailResponse } from "@/app/api/user/assistant-email/route";
import { getAccountScopedKey } from "@/utils/swr";

export function useAssistantEmail(emailAccountId?: string | null) {
  return useSWR<GetAssistantEmailResponse>(
    getAccountScopedKey("/api/user/assistant-email", emailAccountId),
  );
}
