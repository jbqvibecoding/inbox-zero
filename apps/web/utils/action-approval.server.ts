import {
  ActionApprovalStatus,
  ActionType,
  ExecutedActionStatus,
} from "@/generated/prisma/enums";
import prisma from "@/utils/prisma";
import type { Logger } from "@/utils/logger";
import type { ParsedMessage } from "@/utils/types";
import type { EmailProvider } from "@/utils/email/types";
import type { ActionExecutionEmailAccount } from "@/utils/ai/types";
import { SafeError } from "@/utils/error";
import { createEmailProvider } from "@/utils/email/provider";
import { executeActionItem } from "@/utils/ai/choose-rule/execute";
import { persistExecutedActionOutcome } from "@/utils/ai/executed-action-outcome";
import { isThreadNotFoundError } from "@/utils/email/thread-not-found";
import { internalDateToDate } from "@/utils/date";
import {
  type ApprovalOutcome,
  getApprovalExpiryCutoff,
  isApprovalExpired,
} from "@/utils/action-approval";

const MODULE = "action-approval";
const ALREADY_DECIDED_MESSAGE =
  "This action is no longer waiting for approval. Refresh to see its status.";

export async function approvePendingAction({
  executedActionId,
  emailAccount,
  provider,
  logger,
}: {
  executedActionId: string;
  emailAccount: ActionExecutionEmailAccount;
  provider: string;
  logger: Logger;
}): Promise<ApprovalOutcome> {
  const log = logger.with({ module: MODULE, executedActionId });

  const executedAction = await prisma.executedAction.findFirst({
    where: {
      id: executedActionId,
      approvalStatus: ActionApprovalStatus.PENDING,
      executedRule: { emailAccountId: emailAccount.id },
    },
    include: { executedRule: true },
  });
  if (!executedAction) throw new SafeError(ALREADY_DECIDED_MESSAGE);

  if (isApprovalExpired(executedAction.createdAt)) {
    await decidePendingAction({
      executedActionId,
      emailAccountId: emailAccount.id,
      approvalStatus: ActionApprovalStatus.EXPIRED,
    });
    return "EXPIRED";
  }

  const client = await createEmailProvider({
    emailAccountId: emailAccount.id,
    provider,
    logger: log,
  });

  const message = await getMessageIfExists(
    client,
    executedAction.executedRule.messageId,
  );

  if (!message) {
    await decidePendingAction({
      executedActionId,
      emailAccountId: emailAccount.id,
      approvalStatus: ActionApprovalStatus.APPROVED,
    });
    await persistExecutedActionOutcome({
      actionId: executedActionId,
      status: ExecutedActionStatus.SKIPPED,
      error: null,
      logger: log,
    });
    return "EMAIL_MISSING";
  }

  // The reply was written for the thread as it was when the rule ran. Once
  // the user has replied themselves, sending it would answer twice.
  if (
    executedAction.type === ActionType.REPLY &&
    (await hasLaterSentMessage(client, message))
  ) {
    await decidePendingAction({
      executedActionId,
      emailAccountId: emailAccount.id,
      approvalStatus: ActionApprovalStatus.EXPIRED,
    });
    return "ALREADY_REPLIED";
  }

  await decidePendingAction({
    executedActionId,
    emailAccountId: emailAccount.id,
    approvalStatus: ActionApprovalStatus.APPROVED,
  });

  try {
    const outcome = await executeActionItem({
      client,
      action: executedAction,
      executedRule: executedAction.executedRule,
      emailAccount,
      message,
      logger: log,
    });
    return outcome.status;
  } catch (error) {
    log.error("Approved action failed", {
      actionType: executedAction.type,
      error,
    });
    return ExecutedActionStatus.FAILED;
  }
}

export async function rejectPendingAction({
  executedActionId,
  emailAccountId,
}: {
  executedActionId: string;
  emailAccountId: string;
}) {
  await decidePendingAction({
    executedActionId,
    emailAccountId,
    approvalStatus: ActionApprovalStatus.REJECTED,
  });
}

// Closes requests nobody decided in time, oldest first, so they stop showing
// as waiting. Returns the ids it looked at; one decided meanwhile keeps its
// decision.
export async function expireStaleApprovals({
  limit,
}: {
  limit: number;
}): Promise<string[]> {
  const stale = await prisma.executedAction.findMany({
    where: {
      approvalStatus: ActionApprovalStatus.PENDING,
      createdAt: { lt: getApprovalExpiryCutoff() },
    },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: limit,
  });
  if (!stale.length) return [];

  const ids = stale.map((action) => action.id);
  await prisma.executedAction.updateMany({
    where: { id: { in: ids }, approvalStatus: ActionApprovalStatus.PENDING },
    data: {
      approvalStatus: ActionApprovalStatus.EXPIRED,
      approvalDecidedAt: new Date(),
    },
  });

  return ids;
}

// The PENDING check in the update is what makes each decision happen once:
// a second click or a concurrent request matches no row.
async function decidePendingAction({
  executedActionId,
  emailAccountId,
  approvalStatus,
}: {
  executedActionId: string;
  emailAccountId: string;
  approvalStatus: ActionApprovalStatus;
}) {
  const { count } = await prisma.executedAction.updateMany({
    where: {
      id: executedActionId,
      approvalStatus: ActionApprovalStatus.PENDING,
      executedRule: { emailAccountId },
    },
    data: { approvalStatus, approvalDecidedAt: new Date() },
  });
  if (count === 0) throw new SafeError(ALREADY_DECIDED_MESSAGE);
}

async function getMessageIfExists(
  client: EmailProvider,
  messageId: string,
): Promise<ParsedMessage | null> {
  try {
    return await client.getMessage(messageId);
  } catch (error) {
    if (isThreadNotFoundError(error)) return null;
    throw error;
  }
}

async function hasLaterSentMessage(
  client: EmailProvider,
  message: ParsedMessage,
): Promise<boolean> {
  const threadMessages = await client.getThreadMessages(message.threadId);
  const messageDate = internalDateToDate(message.internalDate);

  return threadMessages.some(
    (threadMessage) =>
      threadMessage.id !== message.id &&
      client.isSentMessage(threadMessage) &&
      internalDateToDate(threadMessage.internalDate) > messageDate,
  );
}
