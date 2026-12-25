import { AutomationJobRunStatus } from "@/generated/prisma/enums";
import type { Logger } from "@/utils/logger";
import prisma from "@/utils/prisma";
import { enqueueBackgroundJob } from "@/utils/queue/dispatch";

export async function enqueueAutomationJobRun({
  automationJobRunId,
  logger,
}: {
  automationJobRunId: string;
  logger: Logger;
}) {
  try {
    // Must match the worker at /api/automation-jobs/execute.
    return await enqueueBackgroundJob({
      topic: "automation-jobs-execute",
      body: { automationJobRunId },
      qstash: {
        queueName: "automation-jobs",
        parallelism: 3,
        path: "/api/automation-jobs/execute",
      },
      logger,
    });
  } catch (error) {
    // Left pending, the run would count as in progress and block "Run now".
    await prisma.automationJobRun.update({
      where: { id: automationJobRunId },
      data: {
        status: AutomationJobRunStatus.FAILED,
        processedAt: new Date(),
        error: "Failed to enqueue automation job run",
      },
    });
    throw error;
  }
}
