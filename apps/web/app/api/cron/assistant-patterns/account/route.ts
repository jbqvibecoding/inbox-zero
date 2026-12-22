import { NextResponse } from "next/server";
import { findRepeatedTasksForAccount } from "@/utils/assistant-suggestions/find-repeated-tasks";
import { isAuthorizedCronOrInternalRequest } from "@/utils/cron";
import { captureException } from "@/utils/error";
import { withError } from "@/utils/middleware";
import { assistantPatternsAccountBody } from "./validation";

export const maxDuration = 300;

export const POST = withError(
  "cron/assistant-patterns/account",
  async (request) => {
    if (!isAuthorizedCronOrInternalRequest(request)) {
      captureException(
        new Error("Unauthorized request: api/cron/assistant-patterns/account"),
      );
      return new Response("Unauthorized", { status: 401 });
    }

    const { emailAccountId } = assistantPatternsAccountBody.parse(
      await request.json(),
    );
    const logger = request.logger.with({ emailAccountId });

    const result = await findRepeatedTasksForAccount({
      emailAccountId,
      logger,
    });

    return NextResponse.json(result);
  },
);
