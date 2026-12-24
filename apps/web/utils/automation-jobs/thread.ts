import type { Prisma } from "@/generated/prisma/client";
import type { RoutineResult } from "@/utils/ai/automation-jobs/routine-agent";
import { getTriggerEmailSummary } from "@/utils/automation-jobs/trigger-email";
import prisma from "@/utils/prisma";

export type RoutineRunData = RoutineResult & { name: string; ranAt: string };

// Every result is kept in the routine's own chat, where the user can read it
// again and ask about it.
export async function saveRoutineResultToThread({
  routine,
  runId,
  result,
  now,
}: {
  routine: { id: string; name: string; emailAccountId: string };
  runId: string;
  result: RoutineResult;
  now: Date;
}) {
  const message = {
    id: `routine-run-${runId}`,
    role: "assistant",
    parts: buildMessageParts({
      ...result,
      name: routine.name,
      ranAt: now.toISOString(),
    }) as Prisma.InputJsonValue,
  };

  const thread = await prisma.chat.findFirst({
    where: { automationJob: { id: routine.id }, deletedAt: null },
    select: { id: true },
  });
  if (thread) {
    await prisma.chat.update({
      where: { id: thread.id },
      data: { hasUnread: true, messages: { create: message } },
    });
    return;
  }

  await prisma.chat.create({
    data: {
      emailAccountId: routine.emailAccountId,
      name: routine.name,
      hasUnread: true,
      automationJob: { connect: { id: routine.id } },
      messages: { create: message },
    },
  });
}

// The run is stored in the message's parts because deleting a chat redacts
// those. The text is for clients that don't know the run's own part.
function buildMessageParts(run: RoutineRunData) {
  const email = run.triggerEmail && getTriggerEmailSummary(run.triggerEmail);
  const items = run.items.map(({ text }, index) => `${index + 1}. ${text}`);

  return [
    { type: "data-routineRun", data: run },
    {
      type: "text",
      text: [
        email && `Email from ${email.from}: ${email.subject}`,
        run.headline,
        items.join("\n"),
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];
}
