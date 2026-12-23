import type { ChatMessage } from "@/components/assistant-chat/types";

type PendingEmailActionType = "send_email" | "reply_email" | "forward_email";

type StoredChatMessage = {
  id: string;
  role: string;
  parts: unknown;
  createdAt: Date | string;
};

export function convertToUIMessages(
  messages: StoredChatMessage[],
): ChatMessage[] {
  return messages.map((message) => ({
    id: message.id,
    role: message.role as ChatMessage["role"],
    parts: message.parts as ChatMessage["parts"],
    metadata: { createdAt: new Date(message.createdAt).toISOString() },
  }));
}

export function getPendingEmailSubjectPrefix(
  actionType: PendingEmailActionType,
) {
  if (actionType === "reply_email") return "Re: ";
  if (actionType === "forward_email") return "Fwd: ";
  return "";
}
