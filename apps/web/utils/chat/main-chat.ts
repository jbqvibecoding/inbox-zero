import { MAIN_CHAT_NAME } from "@/utils/chat/chat-name";
import { formatInUserTimezone } from "@/utils/date";
import prisma from "@/utils/prisma";

// Every account has one ongoing chat that Chat opens to. It's created the first
// time it's needed.
export async function getOrCreateMainChatId(emailAccountId: string) {
  const mainChat = await findMainChat(emailAccountId);
  if (mainChat) return mainChat.id;

  // Two tabs can get here at once. The unique column lets one of them create
  // the chat, and both read it back.
  await prisma.chat.createMany({
    data: {
      emailAccountId,
      mainForEmailAccountId: emailAccountId,
      name: MAIN_CHAT_NAME,
    },
    skipDuplicates: true,
  });

  const created = await findMainChat(emailAccountId);
  if (!created) throw new Error("Main chat could not be created");
  return created.id;
}

// Moves the main chat's messages into history as a chat of their own.
export async function startOverMainChat({
  emailAccountId,
  timezone,
  now,
}: {
  emailAccountId: string;
  timezone: string | null;
  now: Date;
}) {
  await prisma.chat.updateMany({
    where: {
      mainForEmailAccountId: emailAccountId,
      messages: { some: {} },
    },
    data: {
      mainForEmailAccountId: null,
      name: `${MAIN_CHAT_NAME} until ${formatInUserTimezone(now, timezone, "MMM d, yyyy")}`,
    },
  });

  return getOrCreateMainChatId(emailAccountId);
}

function findMainChat(emailAccountId: string) {
  return prisma.chat.findUnique({
    where: { mainForEmailAccountId: emailAccountId },
    select: { id: true },
  });
}
