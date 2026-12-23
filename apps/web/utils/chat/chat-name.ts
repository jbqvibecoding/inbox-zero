import { truncate } from "@/utils/string";

export const MAIN_CHAT_NAME = "Main chat";
const MAX_CHAT_NAME_LENGTH = 60;

// Names a new chat after its first message, so tabs and history say what it's
// about. Null when there is no text, such as a message with only an image.
export function getChatName(firstMessage: string | null | undefined) {
  const text = firstMessage?.replace(/\s+/g, " ").trim();
  return text ? truncate(text, MAX_CHAT_NAME_LENGTH) : null;
}
