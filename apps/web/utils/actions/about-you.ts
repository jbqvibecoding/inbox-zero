"use server";

import { ReplyMemoryKind } from "@/generated/prisma/enums";
import {
  memoryIdBody,
  updateChatMemoryBody,
  updateReplyMemoryBody,
} from "@/utils/actions/about-you.validation";
import { actionClient } from "@/utils/actions/safe-action";
import { SafeError } from "@/utils/error";
import prisma from "@/utils/prisma";
import { isDuplicateError, isNotFoundError } from "@/utils/prisma-helpers";

export const updateChatMemoryAction = actionClient
  .metadata({ name: "updateChatMemory" })
  .inputSchema(updateChatMemoryBody)
  .action(async ({ ctx: { emailAccountId }, parsedInput: { id, content } }) => {
    await prisma.chatMemory
      .update({ where: { id, emailAccountId }, data: { content } })
      .catch(throwMemoryUpdateError);
  });

export const deleteChatMemoryAction = actionClient
  .metadata({ name: "deleteChatMemory" })
  .inputSchema(memoryIdBody)
  .action(async ({ ctx: { emailAccountId }, parsedInput: { id } }) => {
    await prisma.chatMemory.deleteMany({ where: { id, emailAccountId } });
  });

export const updateReplyMemoryAction = actionClient
  .metadata({ name: "updateReplyMemory" })
  .inputSchema(updateReplyMemoryBody)
  .action(async ({ ctx: { emailAccountId }, parsedInput: { id, content } }) => {
    await prisma.replyMemory
      .update({ where: { id, emailAccountId }, data: { content } })
      .catch(throwMemoryUpdateError);
  });

export const deleteReplyMemoryAction = actionClient
  .metadata({ name: "deleteReplyMemory" })
  .inputSchema(memoryIdBody)
  .action(async ({ ctx: { emailAccountId }, parsedInput: { id } }) => {
    await prisma.replyMemory.deleteMany({ where: { id, emailAccountId } });
  });

export const resetLearnedWritingStyleAction = actionClient
  .metadata({ name: "resetLearnedWritingStyle" })
  .action(async ({ ctx: { emailAccountId } }) => {
    // The learned style is summarized from preference memories, so they go
    // too. Otherwise the next sync would rebuild the same style from them.
    await prisma.$transaction([
      prisma.replyMemory.deleteMany({
        where: { emailAccountId, kind: ReplyMemoryKind.PREFERENCE },
      }),
      prisma.emailAccount.update({
        where: { id: emailAccountId },
        data: { learnedWritingStyle: null },
      }),
    ]);
  });

function throwMemoryUpdateError(error: unknown): never {
  if (isDuplicateError(error)) {
    throw new SafeError("You already have this memory.");
  }
  if (isNotFoundError(error)) {
    throw new SafeError("This memory no longer exists. Refresh the page.");
  }
  throw error;
}
