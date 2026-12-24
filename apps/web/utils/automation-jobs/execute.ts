import { z } from "zod";
import type { AutomationJob } from "@/generated/prisma/client";
import { AutomationJobRunStatus } from "@/generated/prisma/enums";
import type { RoutineResult } from "@/utils/ai/automation-jobs/routine-agent";
import { aiRunEmailRoutine } from "@/utils/ai/automation-jobs/run-email-routine";
import { aiRunRoutine } from "@/utils/ai/automation-jobs/run-routine";
import {
  gatherEmailRoutineContext,
  gatherRoutineContext,
} from "@/utils/automation-jobs/context";
import {
  deliverRoutine,
  getRoutineDestinations,
} from "@/utils/automation-jobs/deliver";
import { findLatestEmailForRoutine } from "@/utils/automation-jobs/email-trigger";
import { AutomationJobConfigurationError } from "@/utils/automation-jobs/slack";
import { isStaleAutomationJobRun } from "@/utils/automation-jobs/stale";
import { saveRoutineResultToThread } from "@/utils/automation-jobs/thread";
import { createEmailProvider } from "@/utils/email/provider";
import { isThreadNotFoundError } from "@/utils/email/thread-not-found";
import type { EmailProvider } from "@/utils/email/types";
import { SafeError } from "@/utils/error";
import type { EmailAccountWithAI } from "@/utils/llms/types";
import type { Logger } from "@/utils/logger";
import { isActivePremium } from "@/utils/premium";
import prisma from "@/utils/prisma";
import { getUserPremium } from "@/utils/user/get";

export const executeAutomationJobBody = z.object({
  automationJobRunId: z.string().min(1, "Automation job run ID is required"),
});

export async function executeAutomationJobRun({
  automationJobRunId,
  logger,
}: {
  automationJobRunId: string;
  logger: Logger;
}) {
  const run = await prisma.automationJobRun.findUnique({
    where: { id: automationJobRunId },
    include: {
      automationJob: {
        include: {
          emailAccount: {
            select: {
              id: true,
              userId: true,
              email: true,
              name: true,
              about: true,
              multiRuleSelectionEnabled: true,
              sensitiveDataPolicy: true,
              timezone: true,
              calendarBookingLink: true,
              followUpAwaitingReplyDays: true,
              user: {
                select: { aiProvider: true, aiModel: true, aiApiKey: true },
              },
              account: { select: { provider: true } },
            },
          },
        },
      },
    },
  });

  if (!run) {
    logger.warn("Automation job run not found", { automationJobRunId });
    return new Response("Automation job run not found", { status: 404 });
  }

  const runLogger = logger.with({
    automationJobRunId,
    automationJobId: run.automationJobId,
    emailAccountId: run.automationJob.emailAccountId,
  });

  if (run.status === AutomationJobRunStatus.RUNNING) {
    runLogger.info("Automation job run is already RUNNING", {
      createdAt: run.createdAt,
    });
    return new Response("Run currently running", { status: 409 });
  }
  if (run.status !== AutomationJobRunStatus.PENDING) {
    runLogger.info("Automation job run already processed", {
      status: run.status,
    });
    return new Response("Run already processed", { status: 200 });
  }

  if (
    isStaleAutomationJobRun({ scheduledFor: run.scheduledFor ?? run.createdAt })
  ) {
    const skipped = await prisma.automationJobRun.updateMany({
      where: {
        id: automationJobRunId,
        status: AutomationJobRunStatus.PENDING,
      },
      data: {
        status: AutomationJobRunStatus.SKIPPED,
        processedAt: new Date(),
        error: "It started more than an hour late",
      },
    });

    if (skipped.count === 0) {
      runLogger.info("Stale automation job run already claimed");
      return new Response("Run already claimed", { status: 409 });
    }

    runLogger.info("Skipped stale automation job run", {
      scheduledFor: run.scheduledFor,
      createdAt: run.createdAt,
    });
    return new Response("Run skipped because stale", { status: 200 });
  }

  const claimed = await prisma.automationJobRun.updateMany({
    where: {
      id: automationJobRunId,
      status: AutomationJobRunStatus.PENDING,
    },
    data: {
      status: AutomationJobRunStatus.RUNNING,
    },
  });

  if (claimed.count === 0) {
    runLogger.info("Automation job run was claimed by another worker");
    return new Response("Run already claimed", { status: 409 });
  }

  try {
    const { automationJob } = run;
    const { emailAccount } = automationJob;

    if (!automationJob.enabled) {
      runLogger.info("Skipping routine run because the routine is off");
      await markAutomationJobRunSkipped({
        automationJobRunId,
        error: "Routine is turned off",
      });

      return new Response("Routine is turned off", { status: 200 });
    }

    const premium = await getUserPremium({ userId: emailAccount.userId });
    if (!isActivePremium(premium)) {
      runLogger.info("Skipping routine run because owner is not premium");
      await markAutomationJobRunSkipped({
        automationJobRunId,
        error: "Premium is required for routines",
      });

      return new Response("Owner no longer has active premium", {
        status: 200,
      });
    }

    const provider = emailAccount.account.provider;
    if (!provider) {
      throw new AutomationJobConfigurationError(
        "Email provider is not connected",
      );
    }

    const emailProvider = await createEmailProvider({
      emailAccountId: emailAccount.id,
      provider,
      logger: runLogger,
    }).catch((error) => {
      if (error instanceof SafeError && error.message === "No refresh token") {
        throw new AutomationJobConfigurationError(
          "Email account needs to be reconnected",
        );
      }
      throw error;
    });

    const now = new Date();
    const result = await getRoutineResult({
      routine: automationJob,
      messageId: run.messageId,
      emailAccount,
      emailProvider,
      now,
      logger: runLogger,
    });
    // Saved before sending, so the user can still read it if sending fails.
    await saveRoutineResultToThread({
      routine: automationJob,
      runId: run.id,
      result,
      now,
    });
    const outboundMessage = await deliverRoutine({
      destinations: await getRoutineDestinations({
        routine: automationJob,
        emailAccountId: emailAccount.id,
      }),
      runId: run.id,
      routineName: automationJob.name,
      result,
      emailAccount: {
        id: emailAccount.id,
        email: emailAccount.email,
        provider,
        timezone: emailAccount.timezone,
      },
      now,
      logger: runLogger,
    });

    await prisma.automationJobRun.update({
      where: { id: automationJobRunId },
      data: {
        status: AutomationJobRunStatus.SENT,
        processedAt: new Date(),
        outboundMessage,
        error: null,
      },
    });

    return new Response("Routine sent", { status: 200 });
  } catch (error) {
    const errorMessage =
      error instanceof Error
        ? error.message
        : "Failed to execute automation job";
    const isConfigurationError =
      error instanceof AutomationJobConfigurationError;

    if (isConfigurationError) {
      runLogger.warn("Skipped automation job run due to configuration", {
        error,
      });
    } else {
      runLogger.error("Automation job execution failed", { error });
    }

    await prisma.automationJobRun.update({
      where: { id: automationJobRunId },
      data: {
        status: isConfigurationError
          ? AutomationJobRunStatus.SKIPPED
          : AutomationJobRunStatus.FAILED,
        processedAt: new Date(),
        error: errorMessage,
      },
    });

    return new Response(
      isConfigurationError
        ? "Automation job skipped due to configuration"
        : "Automation job execution failed",
      { status: isConfigurationError ? 200 : 500 },
    );
  }
}

async function getRoutineResult({
  routine,
  messageId,
  emailAccount,
  emailProvider,
  now,
  logger,
}: {
  routine: AutomationJob;
  messageId: string | null;
  emailAccount: EmailAccountWithAI & {
    name: string | null;
    followUpAwaitingReplyDays: number | null;
  };
  emailProvider: EmailProvider;
  now: Date;
  logger: Logger;
}): Promise<RoutineResult> {
  if (routine.cronExpression) {
    const context = await gatherRoutineContext({
      emailAccount,
      emailProvider,
      now,
      logger,
    });
    return aiRunRoutine({ routine, context, emailAccount, now, logger });
  }

  const message = messageId
    ? await getTriggerEmail({ messageId, emailProvider })
    : await findLatestEmailForRoutine({
        routine,
        emailProvider,
        emailAccount,
        logger,
      });
  if (!message) {
    throw new AutomationJobConfigurationError(
      messageId
        ? "That email is no longer in your mailbox"
        : "No recent email matches this routine",
    );
  }

  const context = await gatherEmailRoutineContext({
    message,
    emailAccountId: emailAccount.id,
    emailProvider,
    logger,
  });
  return aiRunEmailRoutine({ routine, context, emailAccount, now, logger });
}

async function getTriggerEmail({
  messageId,
  emailProvider,
}: {
  messageId: string;
  emailProvider: EmailProvider;
}) {
  try {
    return await emailProvider.getMessage(messageId);
  } catch (error) {
    if (isThreadNotFoundError(error)) return null;
    throw error;
  }
}

async function markAutomationJobRunSkipped({
  automationJobRunId,
  error,
}: {
  automationJobRunId: string;
  error: string;
}) {
  await prisma.automationJobRun.update({
    where: { id: automationJobRunId },
    data: {
      status: AutomationJobRunStatus.SKIPPED,
      processedAt: new Date(),
      error,
    },
  });
}
