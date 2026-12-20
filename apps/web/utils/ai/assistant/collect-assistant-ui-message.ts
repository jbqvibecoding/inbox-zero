import { readUIMessageStream, type UIMessage } from "ai";
import type { aiProcessAssistantChat } from "@/utils/ai/assistant/chat";

export async function collectAssistantUiMessage({
  result,
  originalMessages,
  assistantMessageId,
}: {
  result: Awaited<ReturnType<typeof aiProcessAssistantChat>>;
  originalMessages: UIMessage[];
  assistantMessageId: string;
}) {
  const stream = result.toUIMessageStream<UIMessage>({
    originalMessages,
    generateMessageId: () => assistantMessageId,
  });

  let assistantMessage: UIMessage | null = null;
  for await (const message of readUIMessageStream<UIMessage>({ stream })) {
    if (message.role === "assistant") assistantMessage = message;
  }

  return assistantMessage;
}

export function getUiMessageText(message: UIMessage): string {
  const text = (message.parts || [])
    .flatMap((part) =>
      part.type === "text" && typeof part.text === "string" ? [part.text] : [],
    )
    .join("\n")
    .trim();

  return text || "Done.";
}
