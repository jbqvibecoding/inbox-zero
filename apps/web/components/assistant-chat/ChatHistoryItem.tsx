"use client";

import { useState } from "react";
import { type LucideIcon, MoreHorizontalIcon } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ChatHistoryEntry } from "@/components/assistant-chat/chat-history-types";
import { getChatHistoryLabel } from "@/components/assistant-chat/chat-history-types";
import { UnreadDot } from "@/components/assistant-chat/UnreadDot";

export type ChatHistoryAction = {
  label: string;
  icon: LucideIcon;
  isDestructive?: boolean;
  onSelect: () => void;
};

export function ChatHistoryItem({
  chat,
  actions,
  onSelect,
}: {
  chat: ChatHistoryEntry;
  actions: ChatHistoryAction[];
  onSelect: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <div className="group/chat-row relative flex items-center">
      <DropdownMenuItem
        className="flex-1 truncate pr-9"
        onSelect={() => onSelect()}
        onPointerLeave={(e) => {
          if (menuOpen) e.preventDefault();
        }}
      >
        <span className="truncate">{getChatHistoryLabel(chat)}</span>
        {chat.hasUnread ? <UnreadDot /> : null}
      </DropdownMenuItem>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen} modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="Chat options"
            className={
              "absolute right-1 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground transition-opacity hover:bg-accent hover:text-foreground focus:opacity-100 focus:outline-none " +
              (menuOpen
                ? "opacity-100"
                : "md:opacity-0 group-hover/chat-row:opacity-100 group-focus-within/chat-row:opacity-100")
            }
            onClick={(e) => {
              e.stopPropagation();
              e.preventDefault();
              setMenuOpen(true);
            }}
          >
            <MoreHorizontalIcon className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          side="right"
          onCloseAutoFocus={(e) => e.preventDefault()}
          onFocusOutside={(e) => e.preventDefault()}
        >
          {actions.map((action) => (
            <DropdownMenuItem
              key={action.label}
              className={
                action.isDestructive
                  ? "text-destructive focus:text-destructive"
                  : undefined
              }
              onSelect={(e) => {
                e.preventDefault();
                setMenuOpen(false);
                action.onSelect();
              }}
            >
              <action.icon className="mr-2 size-4" />
              {action.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
