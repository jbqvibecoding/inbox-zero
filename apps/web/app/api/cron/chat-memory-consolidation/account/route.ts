import { NextResponse } from "next/server";
import { consolidateChatMemoriesForAccount } from "@/utils/ai/assistant/consolidate-chat-memories";
import { isAuthorizedCronOrInternalRequest } from "@/utils/cron";
import { captureException } from "@/utils/error";
import { withError } from "@/utils/middleware";
import { chatMemoryConsolidationAccountBody } from "./validation";

export const maxDuration = 300;

export const POST = withError(
  "cron/chat-memory-consolidation/account",
  async (request) => {
    if (!isAuthorizedCronOrInternalRequest(request)) {
      captureException(
        new Error(
          "Unauthorized request: api/cron/chat-memory-consolidation/account",
        ),
      );
      return new Response("Unauthorized", { status: 401 });
    }

    const { emailAccountId } = chatMemoryConsolidationAccountBody.parse(
      await request.json(),
    );
    const logger = request.logger.with({ emailAccountId });

    const result = await consolidateChatMemoriesForAccount({
      emailAccountId,
      logger,
    });

    return NextResponse.json(result);
  },
);
