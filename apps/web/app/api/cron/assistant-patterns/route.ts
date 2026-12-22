import { NextResponse } from "next/server";
import { getEmailAccountsToFindRepeatedTasks } from "@/utils/assistant-suggestions/find-repeated-tasks";
import {
  getCronSecretHeader,
  hasCronSecret,
  hasPostCronSecret,
} from "@/utils/cron";
import { captureException } from "@/utils/error";
import { type RequestWithLogger, withError } from "@/utils/middleware";
import { enqueueBackgroundJob } from "@/utils/queue/dispatch";
import type { AssistantPatternsAccountBody } from "./account/validation";

export const maxDuration = 300;
const ASSISTANT_PATTERNS_TOPIC = "assistant-patterns";
const ENQUEUE_SPACING_SECONDS = 1;

export const GET = withError("cron/assistant-patterns", async (request) => {
  if (!hasCronSecret(request)) {
    captureException(
      new Error("Unauthorized request: api/cron/assistant-patterns"),
    );
    return new Response("Unauthorized", { status: 401 });
  }

  return runAssistantPatterns(request);
});

export const POST = withError("cron/assistant-patterns", async (request) => {
  if (!(await hasPostCronSecret(request))) {
    captureException(
      new Error("Unauthorized cron request: api/cron/assistant-patterns"),
    );
    return new Response("Unauthorized", { status: 401 });
  }

  return runAssistantPatterns(request);
});

async function runAssistantPatterns(request: RequestWithLogger) {
  const logger = request.logger;
  const emailAccountIds = await getEmailAccountsToFindRepeatedTasks();
  const day = new Date().toISOString().slice(0, 10);

  let enqueued = 0;
  for (const [index, emailAccountId] of emailAccountIds.entries()) {
    try {
      await enqueueBackgroundJob<AssistantPatternsAccountBody>({
        topic: ASSISTANT_PATTERNS_TOPIC,
        body: { emailAccountId },
        vercel: { delaySeconds: index * ENQUEUE_SPACING_SECONDS },
        qstash: {
          queueName: "assistant-patterns",
          parallelism: 3,
          path: "/api/cron/assistant-patterns/account",
          headers: getCronSecretHeader(),
          deduplicationId: `assistant-patterns:${emailAccountId}:${day}`,
        },
        logger,
      });
      enqueued++;
    } catch (error) {
      logger.error("Failed to enqueue the repeated task search", {
        emailAccountId,
        error,
      });
    }
  }

  logger.info("Enqueued the repeated task search", {
    accounts: emailAccountIds.length,
    enqueued,
  });

  return NextResponse.json({ accounts: emailAccountIds.length, enqueued });
}
