"use client";

import { type Ref, useEffect, useRef } from "react";
import {
  getChatHistoryLabel,
  getPinnedChats,
} from "@/components/assistant-chat/chat-history-types";
import type { ChatMessage } from "@/components/assistant-chat/types";
import { UnreadDot } from "@/components/assistant-chat/UnreadDot";
import { useChats } from "@/hooks/useChats";
import { useChat } from "@/providers/ChatProvider";
import { cn } from "@/utils";
import { getChatName, MAIN_CHAT_NAME } from "@/utils/chat/chat-name";

export function ChatTabs() {
  const { chat, chatId, isMainChat, setChatId } = useChat();
  const { data } = useChats(true);
  const isLoaded = !!data;
  const currentTabRef = useRef<HTMLButtonElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: The current tab changes with the open chat and once the tabs load
  useEffect(() => {
    currentTabRef.current?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
  }, [chatId, isLoaded]);

  const tabs = getPinnedChats(data?.chats ?? []).map((pinnedChat) => ({
    id: pinnedChat.id,
    label: getChatHistoryLabel(pinnedChat),
    hasUnread: pinnedChat.hasUnread,
  }));
  const openChat = data?.chats.find(({ id }) => id === chatId);
  if (isLoaded && chatId && !isMainChat && !openChat?.pinnedAt) {
    tabs.push({
      id: chatId,
      label: openChat
        ? getChatHistoryLabel(openChat)
        : (getChatName(getFirstMessageText(chat.messages)) ?? "New chat"),
      hasUnread: false,
    });
  }

  return (
    <nav
      aria-label="Chats"
      className="flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      <ChatTab
        ref={isMainChat ? currentTabRef : undefined}
        label={MAIN_CHAT_NAME}
        isCurrent={isMainChat}
        hasUnread={false}
        onSelect={() => setChatId(null)}
      />
      {tabs.map((tab) => {
        const isCurrent = tab.id === chatId;
        return (
          <ChatTab
            key={tab.id}
            ref={isCurrent ? currentTabRef : undefined}
            label={tab.label}
            isCurrent={isCurrent}
            hasUnread={tab.hasUnread && !isCurrent}
            onSelect={() => setChatId(tab.id)}
          />
        );
      })}
    </nav>
  );
}

function ChatTab({
  ref,
  label,
  isCurrent,
  hasUnread,
  onSelect,
}: {
  ref: Ref<HTMLButtonElement> | undefined;
  label: string;
  isCurrent: boolean;
  hasUnread: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      ref={ref}
      type="button"
      title={label}
      aria-current={isCurrent ? "page" : undefined}
      className={cn(
        "flex h-8 max-w-44 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        isCurrent
          ? "bg-muted font-medium text-foreground"
          : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
      )}
      onClick={onSelect}
    >
      <span className="truncate">{label}</span>
      {hasUnread ? <UnreadDot /> : null}
    </button>
  );
}

function getFirstMessageText(messages: ChatMessage[]) {
  return messages[0]?.parts.find((part) => part.type === "text")?.text;
}
