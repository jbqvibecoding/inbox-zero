import useSWR from "swr";
import type { GetChatResponse } from "@/app/api/chats/[chatId]/route";

export function useChatMessages({
  chatId,
  limit,
}: {
  chatId: string | null;
  limit: number;
}) {
  const { data, error, isLoading, mutate } = useSWR<GetChatResponse>(
    chatId ? `/api/chats/${chatId}?limit=${limit}` : null,
    // Keeps the messages on screen while a higher limit loads.
    { keepPreviousData: true },
  );

  return {
    // Right after a switch, SWR still returns the chat that was open before.
    data: data?.id === chatId ? data : undefined,
    // SWR reports loading again on every retry of a failed request.
    isLoading: isLoading && !error,
    mutate,
  };
}
