import type { Logger } from "@/utils/logger";
import { enqueueBackgroundJob } from "@/utils/queue/dispatch";

// Must match the worker at /api/automation-jobs/execute.
export function enqueueAutomationJobRun({
  automationJobRunId,
  logger,
}: {
  automationJobRunId: string;
  logger: Logger;
}) {
  return enqueueBackgroundJob({
    topic: "automation-jobs-execute",
    body: { automationJobRunId },
    qstash: {
      queueName: "automation-jobs",
      parallelism: 3,
      path: "/api/automation-jobs/execute",
    },
    logger,
  });
}
