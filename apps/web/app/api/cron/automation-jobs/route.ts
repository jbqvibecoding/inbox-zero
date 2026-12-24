import { NextResponse } from "next/server";
import prisma from "@/utils/prisma";
import { withError } from "@/utils/middleware";
import { hasCronSecret, hasPostCronSecret } from "@/utils/cron";
import { captureException } from "@/utils/error";
import type { Logger } from "@/utils/logger";
import {
  getNextAutomationJobRunAt,
  getRoutineTimezone,
} from "@/utils/automation-jobs/cron";
import { AutomationJobRunStatus } from "@/generated/prisma/enums";
import { isDuplicateError } from "@/utils/prisma-helpers";
import { getPremiumUserFilter } from "@/utils/premium";
import { enqueueAutomationJobRun } from "@/utils/automation-jobs/enqueue";

export const maxDuration = 300;

const BATCH_SIZE = 100;
// Leaves time to finish the last batch before the route is cut off.
const TIME_BUDGET_MS = 4 * 60_000;

export const GET = withError("cron/automation-jobs", async (request) => {
  if (!hasCronSecret(request)) {
    captureException(
      new Error("Unauthorized request: api/cron/automation-jobs"),
    );
    return new Response("Unauthorized", { status: 401 });
  }

  const result = await enqueueDueAutomationJobs(request.logger);
  return NextResponse.json(result);
});

export const POST = withError("cron/automation-jobs", async (request) => {
  if (!(await hasPostCronSecret(request))) {
    captureException(
      new Error("Unauthorized cron request: api/cron/automation-jobs"),
    );
    return new Response("Unauthorized", { status: 401 });
  }

  const result = await enqueueDueAutomationJobs(request.logger);
  return NextResponse.json(result);
});

// An organization's routine comes due for all of its members in a timezone at
// once. A run that waits more than an hour is skipped, so one batch per call
// would leave members of a large organization without theirs.
async function enqueueDueAutomationJobs(logger: Logger) {
  const deadline = Date.now() + TIME_BUDGET_MS;
  const total = { due: 0, claimed: 0, queued: 0, skipped: 0, failed: 0 };

  while (Date.now() < deadline) {
    const batch = await enqueueDueBatch(logger);
    total.due += batch.due;
    total.claimed += batch.claimed;
    total.queued += batch.queued;
    total.skipped += batch.skipped;
    total.failed += batch.failed;

    // Only claimed jobs stop being due, so without any the same batch would
    // come back.
    if (batch.due < BATCH_SIZE || batch.claimed === 0) break;
  }

  logger.info("Finished enqueueing due automation jobs", total);

  return total;
}

async function enqueueDueBatch(logger: Logger) {
  const now = new Date();

  const dueJobs = await prisma.automationJob.findMany({
    where: {
      enabled: true,
      nextRunAt: { lte: now },
      emailAccount: getPremiumUserFilter(),
    },
    select: {
      id: true,
      emailAccountId: true,
      nextRunAt: true,
      cronExpression: true,
      timezone: true,
      emailAccount: { select: { timezone: true } },
    },
    orderBy: { nextRunAt: "asc" },
    take: BATCH_SIZE,
  });

  logger.info("Found due automation jobs", { due: dueJobs.length });

  let claimed = 0;
  let queued = 0;
  let skipped = 0;
  let failed = 0;

  for (const { nextRunAt, cronExpression, ...job } of dueJobs) {
    // Only a routine that starts on email has neither, and it is never due.
    if (!nextRunAt || !cronExpression) continue;

    const jobLogger = logger.with({
      automationJobId: job.id,
      emailAccountId: job.emailAccountId,
    });

    let runId: string | null = null;

    try {
      runId = await claimDueJobRun({
        automationJobId: job.id,
        scheduledFor: nextRunAt,
        cronExpression,
        timezone: getRoutineTimezone(job, job.emailAccount),
        now,
      });

      if (!runId) {
        jobLogger.info("Skipped automation job run claim");
        skipped += 1;
        continue;
      }

      claimed += 1;

      const dispatchMode = await enqueueAutomationJobRun({
        automationJobRunId: runId,
        logger: jobLogger,
      });

      jobLogger.info("Queued automation job run", {
        automationJobRunId: runId,
        dispatchMode,
      });

      queued += 1;
    } catch (error) {
      failed += 1;
      jobLogger.error("Failed to enqueue automation job run", { error, runId });

      if (runId) {
        await prisma.automationJobRun.update({
          where: { id: runId },
          data: {
            status: AutomationJobRunStatus.FAILED,
            processedAt: new Date(),
            error: "Failed to enqueue automation job run",
          },
        });
      }
    }
  }

  return {
    due: dueJobs.length,
    claimed,
    queued,
    skipped,
    failed,
  };
}

async function claimDueJobRun({
  automationJobId,
  scheduledFor,
  cronExpression,
  timezone,
  now,
}: {
  automationJobId: string;
  scheduledFor: Date;
  cronExpression: string;
  timezone: string;
  now: Date;
}) {
  try {
    return await prisma.$transaction(async (tx) => {
      const baselineFromDate = scheduledFor > now ? scheduledFor : now;
      const nextRunAt = getNextAutomationJobRunAt({
        cronExpression,
        fromDate: baselineFromDate,
        timezone,
      });

      const claim = await tx.automationJob.updateMany({
        where: {
          id: automationJobId,
          enabled: true,
          nextRunAt: scheduledFor,
        },
        data: { nextRunAt },
      });

      if (claim.count === 0) return null;

      const run = await tx.automationJobRun.create({
        data: {
          automationJobId,
          status: AutomationJobRunStatus.PENDING,
          scheduledFor,
        },
        select: { id: true },
      });

      return run.id;
    });
  } catch (error) {
    if (isDuplicateError(error)) return null;

    throw error;
  }
}
