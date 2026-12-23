import { NextResponse } from "next/server";
import prisma from "@/utils/prisma";
import { withEmailAccount } from "@/utils/middleware";
import { getOrCreateMainChatId } from "@/utils/chat/main-chat";

export type GetChatsResponse = Awaited<ReturnType<typeof getChats>>;

export const GET = withEmailAccount("chats", async (request) => {
  const emailAccountId = request.auth.emailAccountId;
  const result = await getChats({ emailAccountId });
  return NextResponse.json(result);
});

async function getChats({ emailAccountId }: { emailAccountId: string }) {
  const mainChatId = await getOrCreateMainChatId(emailAccountId);
  const chats = await prisma.chat.findMany({
    where: {
      emailAccountId,
      deletedAt: null,
      // A main chat nothing was said in yet isn't history.
      OR: [{ mainForEmailAccountId: null }, { messages: { some: {} } }],
    },
    orderBy: { updatedAt: "desc" },
  });

  return { mainChatId, chats };
}
