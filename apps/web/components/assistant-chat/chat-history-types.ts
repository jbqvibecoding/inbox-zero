import sortBy from "lodash/sortBy";
import type { GetChatsResponse } from "@/app/api/chats/route";

export type ChatHistoryEntry = GetChatsResponse["chats"][number];

export function getChatHistoryLabel(
  chat: Pick<ChatHistoryEntry, "name" | "createdAt">,
): string {
  return chat.name ?? `Chat from ${new Date(chat.createdAt).toLocaleString()}`;
}

// Oldest pin first, so a tab keeps its place when another chat is pinned.
export function getPinnedChats(chats: ChatHistoryEntry[]) {
  return sortBy(
    chats.filter((chat) => chat.pinnedAt),
    (chat) => new Date(chat.pinnedAt ?? 0).getTime(),
  );
}
