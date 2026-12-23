"use server";

import { actionClient } from "@/utils/actions/safe-action";
import {
  deleteChatBody,
  markChatReadBody,
  renameChatBody,
  setChatPinnedBody,
} from "@/utils/actions/chat.validation";
import prisma from "@/utils/prisma";
import { SafeError } from "@/utils/error";
import { startOverMainChat } from "@/utils/chat/main-chat";
import { softDeleteChat } from "@/utils/chat/soft-delete";

export const deleteChatAction = actionClient
  .metadata({ name: "deleteChat" })
  .inputSchema(deleteChatBody)
  .action(async ({ ctx: { emailAccountId }, parsedInput: { chatId } }) => {
    const deleted = await softDeleteChat({ chatId, emailAccountId });
    if (!deleted) throw new SafeError("Chat not found.");
  });

export const renameChatAction = actionClient
  .metadata({ name: "renameChat" })
  .inputSchema(renameChatBody)
  .action(
    async ({ ctx: { emailAccountId }, parsedInput: { chatId, name } }) => {
      const result = await prisma.chat.updateMany({
        where: { id: chatId, emailAccountId, deletedAt: null },
        data: { name },
      });

      if (result.count === 0) throw new SafeError("Chat not found.");
    },
  );

export const setChatPinnedAction = actionClient
  .metadata({ name: "setChatPinned" })
  .inputSchema(setChatPinnedBody)
  .action(
    async ({ ctx: { emailAccountId }, parsedInput: { chatId, pinned } }) => {
      const result = await prisma.chat.updateMany({
        where: {
          id: chatId,
          emailAccountId,
          deletedAt: null,
          // The main chat always has its own tab.
          mainForEmailAccountId: null,
        },
        data: { pinnedAt: pinned ? new Date() : null },
      });

      if (result.count === 0) throw new SafeError("Chat not found.");
    },
  );

export const markChatReadAction = actionClient
  .metadata({ name: "markChatRead" })
  .inputSchema(markChatReadBody)
  .action(async ({ ctx: { emailAccountId }, parsedInput: { chatId } }) => {
    await prisma.chat.updateMany({
      where: { id: chatId, emailAccountId, hasUnread: true },
      data: { hasUnread: false },
    });
  });

export const startOverMainChatAction = actionClient
  .metadata({ name: "startOverMainChat" })
  .action(async ({ ctx: { emailAccountId } }) => {
    const emailAccount = await prisma.emailAccount.findUnique({
      where: { id: emailAccountId },
      select: { timezone: true },
    });

    return {
      mainChatId: await startOverMainChat({
        emailAccountId,
        timezone: emailAccount?.timezone ?? null,
        now: new Date(),
      }),
    };
  });
