import {
  ActionApprovalStatus,
  ActionType,
  ExecutedActionStatus,
} from "@/generated/prisma/enums";
import groupBy from "lodash/groupBy";
import type { Prisma } from "@/generated/prisma/client";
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
import { getSuggestionDismissalKey } from "@/utils/assistant-suggestions/dismissals";
import {
  type ApprovalOutcome,
  getApprovalExpiryCutoff,
  isApprovalExpired,
  STOP_ASKING_STREAK,
} from "@/utils/action-approval";

const MODULE = "action-approval";
const ALREADY_DECIDED_MESSAGE =
  "This action is no longer waiting for approval. Refresh to see its status.";

// Older items can no longer be approved, so they don't count as waiting.
export function getPendingApprovalWhere(emailAccountId: string) {
  return {
    approvalStatus: ActionApprovalStatus.PENDING,
    createdAt: { gte: getApprovalExpiryCutoff() },
    executedRule: { emailAccountId },
  } satisfies Prisma.ExecutedActionWhereInput;
}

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

type StopAskingSuggestion = {
  ruleId: string;
  ruleName: string;
  actionType: ActionType;
  integrationName: string | null;
};

// Suggests letting a rule's action run without asking once the user approved
// it STOP_ASKING_STREAK times in a row. Saving a rule recreates its actions,
// so an edit starts a new streak: approvals of the old action don't count.
// "Not now" on the suggestion starts a new streak too.
export async function getStopAskingSuggestions({
  emailAccountId,
  ruleId,
}: {
  emailAccountId: string;
  ruleId?: string;
}): Promise<StopAskingSuggestion[]> {
  const actions = await prisma.action.findMany({
    where: { emailAccountId, requireApproval: true, ...(ruleId && { ruleId }) },
    select: {
      type: true,
      integrationName: true,
      updatedAt: true,
      rule: { select: { id: true, name: true } },
    },
  });
  if (!actions.length) return [];

  const actionsByKey = groupBy(actions, (action) =>
    getSuggestionDismissalKey({
      type: "stop-asking",
      ruleId: action.rule.id,
      actionType: action.type,
      integrationName: action.integrationName,
    }),
  );
  const dismissals = await prisma.assistantSuggestionDismissal.findMany({
    where: { emailAccountId, key: { in: Object.keys(actionsByKey) } },
    select: { key: true, dismissedAt: true },
  });
  const dismissedAt = new Map(
    dismissals.map((dismissal) => [dismissal.key, dismissal.dismissedAt]),
  );

  const suggestions = await Promise.all(
    Object.entries(actionsByKey).map(async ([key, [first, ...rest]]) => {
      if (!first) return null;

      const since = new Date(
        Math.max(
          first.updatedAt.getTime(),
          ...rest.map((action) => action.updatedAt.getTime()),
          dismissedAt.get(key)?.getTime() ?? 0,
        ),
      );
      const decisions = await prisma.executedAction.findMany({
        where: {
          type: first.type,
          integrationName: first.integrationName,
          approvalStatus: {
            in: [ActionApprovalStatus.APPROVED, ActionApprovalStatus.REJECTED],
          },
          approvalDecidedAt: { gte: since },
          executedRule: { emailAccountId, ruleId: first.rule.id },
        },
        select: { approvalStatus: true },
        orderBy: { approvalDecidedAt: "desc" },
        take: STOP_ASKING_STREAK,
      });

      const isStreak =
        decisions.length === STOP_ASKING_STREAK &&
        decisions.every(
          (decision) =>
            decision.approvalStatus === ActionApprovalStatus.APPROVED,
        );
      if (!isStreak) return null;

      return {
        ruleId: first.rule.id,
        ruleName: first.rule.name,
        actionType: first.type,
        integrationName: first.integrationName,
      };
    }),
  );

  return suggestions.filter(
    (suggestion): suggestion is StopAskingSuggestion => suggestion !== null,
  );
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
