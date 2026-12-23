"use client";

import { useState } from "react";
import { useAction } from "next-safe-action/hooks";
import {
  HistoryIcon,
  Loader2,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  RotateCcwIcon,
  Trash2Icon,
} from "lucide-react";
import {
  type ChatHistoryAction,
  ChatHistoryItem,
} from "@/components/assistant-chat/ChatHistoryItem";
import {
  type ChatHistoryEntry,
  getChatHistoryLabel,
  getPinnedChats,
} from "@/components/assistant-chat/chat-history-types";
import { DeleteChatDialog } from "@/components/assistant-chat/DeleteChatDialog";
import { RenameChatDialog } from "@/components/assistant-chat/RenameChatDialog";
import { UnreadDot } from "@/components/assistant-chat/UnreadDot";
import { LoadingContent } from "@/components/LoadingContent";
import { toastError, toastSuccess } from "@/components/Toast";
import { Tooltip } from "@/components/Tooltip";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useChats } from "@/hooks/useChats";
import { useChat } from "@/providers/ChatProvider";
import { useAccount } from "@/providers/EmailAccountProvider";
import {
  setChatPinnedAction,
  startOverMainChatAction,
} from "@/utils/actions/chat";
import { getActionErrorMessage } from "@/utils/error";

export function ChatHistoryDropdown() {
  const { emailAccountId } = useAccount();
  const { chatId, setChatId } = useChat();
  const { data, error, isLoading, mutate } = useChats(true);
  const [open, setOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<ChatHistoryEntry | null>(
    null,
  );
  const [deleteTarget, setDeleteTarget] = useState<ChatHistoryEntry | null>(
    null,
  );

  const { execute: setPinned } = useAction(
    setChatPinnedAction.bind(null, emailAccountId),
    {
      onSuccess: () => mutate(),
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
      },
    },
  );
  const { execute: startOver } = useAction(
    startOverMainChatAction.bind(null, emailAccountId),
    {
      onSuccess: async () => {
        await mutate();
        setChatId(null);
        toastSuccess({
          description:
            "Main chat started over. The earlier messages are in your chat history.",
        });
      },
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
      },
    },
  );

  const chats = data?.chats ?? [];
  const mainChat = chats.find(({ id }) => id === data?.mainChatId);
  const recentChats = chats.filter(
    (chat) => chat !== mainChat && !chat.pinnedAt,
  );
  // Pinned chats show their dot on their tab.
  const hasHiddenUnread = recentChats.some(
    (chat) => chat.hasUnread && chat.id !== chatId,
  );

  const openChat = (id: string | null) => {
    setOpen(false);
    setChatId(id);
  };

  const renderChat = (chat: ChatHistoryEntry) => (
    <ChatHistoryItem
      key={chat.id}
      chat={chat}
      onSelect={() => openChat(chat.id)}
      actions={[
        chat.pinnedAt
          ? {
              label: "Unpin",
              icon: PinOffIcon,
              onSelect: () => setPinned({ chatId: chat.id, pinned: false }),
            }
          : {
              label: "Pin",
              icon: PinIcon,
              onSelect: () => setPinned({ chatId: chat.id, pinned: true }),
            },
        {
          label: "Rename",
          icon: PencilIcon,
          onSelect: () => {
            setOpen(false);
            setRenameTarget(chat);
          },
        },
        {
          label: "Delete",
          icon: Trash2Icon,
          isDestructive: true,
          onSelect: () => {
            setOpen(false);
            setDeleteTarget(chat);
          },
        },
      ]}
    />
  );
  const mainChatActions: ChatHistoryAction[] = [
    {
      label: "Start over",
      icon: RotateCcwIcon,
      onSelect: () => {
        setOpen(false);
        startOver();
      },
    },
  ];

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <Tooltip content="View previous conversations">
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="relative"
              onClick={() => mutate()}
            >
              <HistoryIcon className="size-5" />
              <span className="sr-only">Chat History</span>
              {hasHiddenUnread ? (
                <UnreadDot className="absolute right-1.5 top-1.5" />
              ) : null}
            </Button>
          </DropdownMenuTrigger>
        </Tooltip>
        <DropdownMenuContent align="end" className="w-72">
          <LoadingContent
            loading={isLoading}
            error={error}
            loadingComponent={
              <DropdownMenuItem
                disabled
                className="flex items-center justify-center"
              >
                <Loader2 className="mr-2 size-4 animate-spin" />
                Loading chats...
              </DropdownMenuItem>
            }
            errorComponent={
              <DropdownMenuItem disabled>Error loading chats</DropdownMenuItem>
            }
          >
            {chats.length === 0 ? (
              <DropdownMenuItem disabled>
                No previous chats found
              </DropdownMenuItem>
            ) : null}
            {mainChat ? (
              <ChatHistoryItem
                chat={mainChat}
                onSelect={() => openChat(null)}
                actions={mainChatActions}
              />
            ) : null}
            <ChatHistorySection label="Pinned">
              {getPinnedChats(chats).map(renderChat)}
            </ChatHistorySection>
            <ChatHistorySection label="Recent">
              {recentChats.map(renderChat)}
            </ChatHistorySection>
          </LoadingContent>
        </DropdownMenuContent>
      </DropdownMenu>

      <RenameChatDialog
        open={renameTarget !== null}
        onOpenChange={(value) => {
          if (!value) setRenameTarget(null);
        }}
        chatId={renameTarget?.id ?? ""}
        currentName={renameTarget?.name ?? ""}
        defaultLabel={renameTarget ? getChatHistoryLabel(renameTarget) : ""}
        onRenamed={mutate}
      />
      <DeleteChatDialog
        open={deleteTarget !== null}
        onOpenChange={(value) => {
          if (!value) setDeleteTarget(null);
        }}
        chatId={deleteTarget?.id ?? ""}
        label={deleteTarget ? getChatHistoryLabel(deleteTarget) : ""}
        onDeleted={() => {
          if (deleteTarget && chatId === deleteTarget.id) setChatId(null);
          mutate();
        }}
      />
    </>
  );
}

function ChatHistorySection({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode[];
}) {
  if (children.length === 0) return null;

  return (
    <>
      <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
        {label}
      </DropdownMenuLabel>
      {children}
    </>
  );
}
