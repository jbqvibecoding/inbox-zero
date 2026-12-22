import { NextResponse } from "next/server";
import { ReplyMemoryKind } from "@/generated/prisma/enums";
import { REDACTED_TEXT } from "@/utils/chat/soft-delete";
import { withEmailAccount } from "@/utils/middleware";
import prisma from "@/utils/prisma";

const MEMORY_LIST_LIMIT = 200;

export type GetAboutYouResponse = Awaited<ReturnType<typeof getAboutYou>>;

export const GET = withEmailAccount("user/about-you", async (request) => {
  const { emailAccountId } = request.auth;
  return NextResponse.json(await getAboutYou({ emailAccountId }));
});

async function getAboutYou({ emailAccountId }: { emailAccountId: string }) {
  // Deleting a chat redacts the memories saved in it.
  const chatMemoryWhere = { emailAccountId, content: { not: REDACTED_TEXT } };
  // Preference memories only feed the learned writing style, which the page
  // shows instead of them.
  const replyMemoryWhere = {
    emailAccountId,
    kind: { not: ReplyMemoryKind.PREFERENCE },
  };

  const [
    emailAccount,
    learnedStylePreferenceCount,
    chatMemories,
    chatMemoryCount,
    replyMemories,
    replyMemoryCount,
  ] = await Promise.all([
    prisma.emailAccount.findUnique({
      where: { id: emailAccountId },
      select: { learnedWritingStyle: true, chatMemoriesTidiedAt: true },
    }),
    prisma.replyMemory.count({
      where: { emailAccountId, kind: ReplyMemoryKind.PREFERENCE },
    }),
    prisma.chatMemory.findMany({
      where: chatMemoryWhere,
      orderBy: { createdAt: "desc" },
      take: MEMORY_LIST_LIMIT,
      select: { id: true, content: true, createdAt: true, chatId: true },
    }),
    prisma.chatMemory.count({ where: chatMemoryWhere }),
    prisma.replyMemory.findMany({
      where: replyMemoryWhere,
      orderBy: { updatedAt: "desc" },
      take: MEMORY_LIST_LIMIT,
      select: {
        id: true,
        content: true,
        kind: true,
        scopeType: true,
        scopeValue: true,
        updatedAt: true,
        _count: { select: { sources: true } },
        sources: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: {
            createdAt: true,
            draftSendLog: {
              select: {
                sentMessageId: true,
                executedAction: {
                  select: { executedRule: { select: { threadId: true } } },
                },
              },
            },
          },
        },
      },
    }),
    prisma.replyMemory.count({ where: replyMemoryWhere }),
  ]);

  return {
    learnedWritingStyle: emailAccount?.learnedWritingStyle ?? null,
    learnedStylePreferenceCount,
    chatMemories,
    chatMemoryCount,
    chatMemoriesTidiedAt: emailAccount?.chatMemoriesTidiedAt ?? null,
    replyMemories: replyMemories.map(({ _count, sources, ...memory }) => {
      const latestSource = sources[0];
      return {
        ...memory,
        sourceCount: _count.sources,
        lastLearnedAt: latestSource?.createdAt ?? null,
        // The user's sent reply, which is what the memory was learned from.
        lastSentReply: latestSource
          ? {
              threadId:
                latestSource.draftSendLog.executedAction.executedRule.threadId,
              messageId: latestSource.draftSendLog.sentMessageId,
            }
          : null,
      };
    }),
    replyMemoryCount,
  };
}
