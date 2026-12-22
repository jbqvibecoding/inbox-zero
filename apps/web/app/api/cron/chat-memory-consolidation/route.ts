import { NextResponse } from "next/server";
import { getEmailAccountsToTidyChatMemories } from "@/utils/ai/assistant/consolidate-chat-memories";
import {
  getCronSecretHeader,
  hasCronSecret,
  hasPostCronSecret,
} from "@/utils/cron";
import { captureException } from "@/utils/error";
import { type RequestWithLogger, withError } from "@/utils/middleware";
import { enqueueBackgroundJob } from "@/utils/queue/dispatch";
import type { ChatMemoryConsolidationAccountBody } from "./account/validation";

export const maxDuration = 300;
const CHAT_MEMORY_CONSOLIDATION_TOPIC = "chat-memory-consolidation";
const ENQUEUE_SPACING_SECONDS = 1;

export const GET = withError(
  "cron/chat-memory-consolidation",
  async (request) => {
    if (!hasCronSecret(request)) {
      captureException(
        new Error("Unauthorized request: api/cron/chat-memory-consolidation"),
      );
      return new Response("Unauthorized", { status: 401 });
    }

    return runChatMemoryConsolidation(request);
  },
);

export const POST = withError(
  "cron/chat-memory-consolidation",
  async (request) => {
    if (!(await hasPostCronSecret(request))) {
      captureException(
        new Error(
          "Unauthorized cron request: api/cron/chat-memory-consolidation",
        ),
      );
      return new Response("Unauthorized", { status: 401 });
    }

    return runChatMemoryConsolidation(request);
  },
);

async function runChatMemoryConsolidation(request: RequestWithLogger) {
  const logger = request.logger;
  const emailAccountIds = await getEmailAccountsToTidyChatMemories();
  const day = new Date().toISOString().slice(0, 10);

  let enqueued = 0;
  for (const [index, emailAccountId] of emailAccountIds.entries()) {
    try {
      await enqueueBackgroundJob<ChatMemoryConsolidationAccountBody>({
        topic: CHAT_MEMORY_CONSOLIDATION_TOPIC,
        body: { emailAccountId },
        vercel: { delaySeconds: index * ENQUEUE_SPACING_SECONDS },
        qstash: {
          queueName: "chat-memory-consolidation",
          parallelism: 3,
          path: "/api/cron/chat-memory-consolidation/account",
          headers: getCronSecretHeader(),
          deduplicationId: `chat-memory-consolidation:${emailAccountId}:${day}`,
        },
        logger,
      });
      enqueued++;
    } catch (error) {
      logger.error("Failed to enqueue chat memory consolidation", {
        emailAccountId,
        error,
      });
    }
  }

  logger.info("Enqueued chat memory consolidation", {
    accounts: emailAccountIds.length,
    enqueued,
  });

  return NextResponse.json({ accounts: emailAccountIds.length, enqueued });
}
