import groupBy from "lodash/groupBy";
import { ONE_DAY_MS } from "@/utils/date";
import prisma from "@/utils/prisma";
import { isDuplicateError } from "@/utils/prisma-helpers";

export const MAX_EMAIL_RUNS_PER_DAY = 20;

// When each routine that has used up its runs can start on an email again.
export async function getEmailRunLimitEnds(automationJobIds: string[]) {
  const runs = await prisma.automationJobRun.findMany({
    where: getRecentEmailRunsWhere(automationJobIds),
    orderBy: { createdAt: "desc" },
    select: { automationJobId: true, createdAt: true },
  });

  const limitEnds = new Map<string, Date>();
  for (const [automationJobId, jobRuns] of Object.entries(
    groupBy(runs, "automationJobId"),
  )) {
    const lastAllowedRun = jobRuns[MAX_EMAIL_RUNS_PER_DAY - 1];
    if (!lastAllowedRun) continue;

    limitEnds.set(
      automationJobId,
      new Date(lastAllowedRun.createdAt.getTime() + ONE_DAY_MS),
    );
  }

  return limitEnds;
}

// Null when the routine already ran on this email, or has no runs left.
export async function createEmailRun({
  automationJobId,
  messageId,
}: {
  automationJobId: string;
  messageId: string;
}) {
  try {
    const [, run, runCount] = await prisma.$transaction([
      // Emails are processed in parallel. The lock makes them take turns, so a
      // burst can't start more runs than the limit.
      prisma.$queryRaw`
        SELECT id FROM "AutomationJob" WHERE id = ${automationJobId} FOR UPDATE
      `,
      prisma.automationJobRun.create({
        data: { automationJobId, messageId },
        select: { id: true },
      }),
      prisma.automationJobRun.count({
        where: getRecentEmailRunsWhere([automationJobId]),
      }),
    ]);
    if (runCount <= MAX_EMAIL_RUNS_PER_DAY) return run.id;

    await prisma.automationJobRun.delete({ where: { id: run.id } });
    return null;
  } catch (error) {
    if (isDuplicateError(error)) return null;
    throw error;
  }
}

function getRecentEmailRunsWhere(automationJobIds: string[]) {
  return {
    automationJobId: { in: automationJobIds },
    messageId: { not: null },
    createdAt: { gt: new Date(Date.now() - ONE_DAY_MS) },
  };
}
