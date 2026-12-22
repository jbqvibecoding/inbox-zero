import useSWR from "swr";
import type { GetAboutYouResponse } from "@/app/api/user/about-you/route";
import { getAccountScopedKey } from "@/utils/swr";

export function useAboutYou(emailAccountId?: string | null) {
  return useSWR<GetAboutYouResponse>(
    getAccountScopedKey("/api/user/about-you", emailAccountId),
  );
}
