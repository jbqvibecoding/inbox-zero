import { z } from "zod";

const chatIdBody = z.object({
  chatId: z.string().trim().min(1),
});

export const deleteChatBody = chatIdBody;
export type DeleteChatBody = z.infer<typeof deleteChatBody>;

export const renameChatFormBody = z.object({
  name: z.string().trim().min(1, "Name is required").max(200),
});
export type RenameChatFormBody = z.infer<typeof renameChatFormBody>;

export const renameChatBody = renameChatFormBody.extend({
  chatId: z.string().trim().min(1),
});
export type RenameChatBody = z.infer<typeof renameChatBody>;

export const setChatPinnedBody = chatIdBody.extend({ pinned: z.boolean() });
export type SetChatPinnedBody = z.infer<typeof setChatPinnedBody>;

export const markChatReadBody = chatIdBody;
export type MarkChatReadBody = z.infer<typeof markChatReadBody>;
