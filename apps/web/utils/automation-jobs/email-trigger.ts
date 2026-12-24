import sortBy from "lodash/sortBy";
import { env } from "@/env";
import type { AutomationJob } from "@/generated/prisma/client";
import { AutomationJobRunStatus } from "@/generated/prisma/enums";
import { aiFindRoutinesForEmail } from "@/utils/ai/automation-jobs/match-email";
import { matchesStaticRule } from "@/utils/ai/choose-rule/match-rules";
import {
  createEmailRun,
  getEmailRunLimitEnds,
} from "@/utils/automation-jobs/email-runs";
import { enqueueAutomationJobRun } from "@/utils/automation-jobs/enqueue";
import { getMessageTimestamp } from "@/utils/email/message-timestamp";
import type { EmailProvider } from "@/utils/email/types";
import { isWhitelistedSender } from "@/utils/email/whitelist";
import { isFromUserAddress } from "@/utils/filebot/is-filebot-email";
import type { EmailAccountWithAI } from "@/utils/llms/types";
import type { Logger } from "@/utils/logger";
import prisma from "@/utils/prisma";
import type { ParsedMessage } from "@/utils/types";

const RECENT_INBOX_LIMIT = 20;
const MAX_CONDITION_CHECKS = 10;

export type EmailRoutine = Pick<
  AutomationJob,
  "id" | "emailFrom" | "emailSubject" | "emailCondition"
>;

export async function startRoutinesForEmail({
  routines,
  message,
  emailAccount,
  logger,
}: {
  routines: EmailRoutine[];
  message: ParsedMessage;
  emailAccount: EmailAccountWithAI;
  logger: Logger;
}) {
  const candidates = routines.filter((routine) =>
    matchesFilters({ routine, message, userEmail: emailAccount.email, logger }),
  );
  if (candidates.length === 0) return;

  const limitEnds = await getEmailRunLimitEnds(candidates.map(({ id }) => id));
  const available = candidates.filter(({ id }) => !limitEnds.has(id));
  if (available.length < candidates.length) {
    logger.info("Left out routines that reached their daily limit", {
      count: candidates.length - available.length,
    });
  }

  const withCondition = available.filter((routine) => routine.emailCondition);
  const matches = available.filter((routine) => !routine.emailCondition);
  if (withCondition.length > 0) {
    try {
      matches.push(
        ...(await aiFindRoutinesForEmail({
          routines: withCondition,
          message,
          emailAccount,
        })),
      );
    } catch (error) {
      logger.error("Could not check routine conditions", { error });
    }
  }

  for (const routine of matches) {
    await startRoutine({ routine, message, logger });
  }
}

// The email "Run now" uses, so the user can try a routine without waiting.
export async function findLatestEmailForRoutine({
  routine,
  emailProvider,
  emailAccount,
  logger,
}: {
  routine: EmailRoutine;
  emailProvider: EmailProvider;
  emailAccount: EmailAccountWithAI;
  logger: Logger;
}): Promise<ParsedMessage | null> {
  const inbox = await emailProvider.getInboxMessages(RECENT_INBOX_LIMIT);
  const candidates = sortBy(
    inbox.filter((message) =>
      matchesFilters({
        routine,
        message,
        userEmail: emailAccount.email,
        logger,
      }),
    ),
    (message) => -getMessageTimestamp(message),
  );
  if (!routine.emailCondition) return candidates[0] ?? null;

  for (const message of candidates.slice(0, MAX_CONDITION_CHECKS)) {
    const matches = await aiFindRoutinesForEmail({
      routines: [routine],
      message,
      emailAccount,
    });
    if (matches.length > 0) return message;
  }

  return null;
}

async function startRoutine({
  routine,
  message,
  logger,
}: {
  routine: EmailRoutine;
  message: ParsedMessage;
  logger: Logger;
}) {
  const runId = await createEmailRun({
    automationJobId: routine.id,
    messageId: message.id,
  });
  if (!runId) return;

  const runLogger = logger.with({
    automationJobId: routine.id,
    automationJobRunId: runId,
  });

  try {
    await enqueueAutomationJobRun({
      automationJobRunId: runId,
      logger: runLogger,
    });
    runLogger.info("Queued routine for email");
  } catch (error) {
    runLogger.error("Failed to queue routine for email", { error });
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

// Everything that can be checked without AI. A routine with only a condition
// passes, since the condition is checked after this.
function matchesFilters({
  routine,
  message,
  userEmail,
  logger,
}: {
  routine: EmailRoutine;
  message: ParsedMessage;
  userEmail: string;
  logger: Logger;
}) {
  const { from } = message.headers;

  // A routine's own result arrives as one of these, and would start it again.
  if (
    isFromUserAddress({ userEmail, from }) ||
    isWhitelistedSender(from, env.RESEND_FROM_EMAIL)
  ) {
    return false;
  }

  if (!routine.emailFrom && !routine.emailSubject) {
    return !!routine.emailCondition;
  }

  // Rules match the subject's case; people don't expect that here.
  return matchesStaticRule(
    {
      from: routine.emailFrom,
      to: null,
      subject: routine.emailSubject?.toLowerCase() ?? null,
      body: null,
    },
    {
      ...message,
      headers: { ...message.headers, subject: message.subject.toLowerCase() },
    },
    logger,
  );
}
