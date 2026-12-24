import { NextResponse } from "next/server";
import { AutomationJobRunStatus } from "@/generated/prisma/enums";
import { getRoutineTimezone } from "@/utils/automation-jobs/cron";
import {
  getEmailRunLimitEnds,
  MAX_EMAIL_RUNS_PER_DAY,
} from "@/utils/automation-jobs/email-runs";
import { MAX_ROUTINES } from "@/utils/automation-jobs/routines";
import {
  describeRoutineSchedule,
  parseRoutineCron,
} from "@/utils/automation-jobs/schedule";
import { withEmailAccount } from "@/utils/middleware";
import prisma from "@/utils/prisma";
import { getAccountTimezone } from "@/utils/timezone";

export type GetRoutinesResponse = Awaited<ReturnType<typeof getData>>;

export const GET = withEmailAccount("user/routines", async (request) => {
  const { emailAccountId } = request.auth;
  const result = await getData({ emailAccountId });
  return NextResponse.json(result);
});

async function getData({ emailAccountId }: { emailAccountId: string }) {
  const [emailAccount, routines] = await Promise.all([
    prisma.emailAccount.findUnique({
      where: { id: emailAccountId },
      select: { timezone: true },
    }),
    prisma.automationJob.findMany({
      where: { emailAccountId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        name: true,
        enabled: true,
        prompt: true,
        cronExpression: true,
        timezone: true,
        emailFrom: true,
        emailSubject: true,
        emailCondition: true,
        sendEmail: true,
        sendToChat: true,
        nextRunAt: true,
        chatId: true,
        organizationRoutine: { select: { enabled: true } },
        runs: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: {
            status: true,
            createdAt: true,
            processedAt: true,
            error: true,
          },
        },
      },
    }),
  ]);

  const accountTimezone = emailAccount?.timezone ?? null;
  const emailRunLimitEnds = await getEmailRunLimitEnds(
    routines
      .filter(({ cronExpression }) => !cronExpression)
      .map(({ id }) => id),
  );

  return {
    timezone: getAccountTimezone(accountTimezone),
    maxRoutines: MAX_ROUTINES,
    maxEmailRunsPerDay: MAX_EMAIL_RUNS_PER_DAY,
    routines: routines.map(({ runs: [lastRun], ...routine }) => {
      const { cronExpression } = routine;
      const timezone = getRoutineTimezone(routine, {
        timezone: accountTimezone,
      });

      return {
        ...routine,
        timezone,
        trigger: cronExpression ? ("schedule" as const) : ("email" as const),
        schedule: cronExpression ? parseRoutineCron(cronExpression) : null,
        scheduleDescription: cronExpression
          ? describeRoutineSchedule({ cronExpression, timezone })
          : null,
        // Set while an email routine has no automatic runs left.
        emailRunLimitEndsAt: emailRunLimitEnds.get(routine.id) ?? null,
        lastRun: lastRun
          ? {
              status: lastRun.status,
              at: lastRun.processedAt ?? lastRun.createdAt,
              // Skip reasons are written for the user; failure errors are not.
              skipReason:
                lastRun.status === AutomationJobRunStatus.SKIPPED
                  ? lastRun.error
                  : null,
            }
          : null,
      };
    }),
  };
}
