import { subDays } from "date-fns/subDays";
import groupBy from "lodash/groupBy";
import uniq from "lodash/uniq";
import { isUnsubscribeSuggestion } from "@/app/(app)/[emailAccountId]/bulk-unsubscribe/suggestions";
import { env } from "@/env";
import {
  type ActionType,
  AssistantPatternSuggestionStatus,
  ClassificationFeedbackEventType,
  ThreadTrackerType,
} from "@/generated/prisma/enums";
import { getStopAskingSuggestions } from "@/utils/action-approval.server";
import { DEFAULT_FOLLOW_UP_DAYS } from "@/utils/actions/follow-up-reminders.validation";
import { getSuggestionDismissalKey } from "@/utils/assistant-suggestions/dismissals";
import { canUseRoutines } from "@/utils/automation-jobs/routines";
import {
  canonicalizeEmailAddress,
  getNewsletterSenderDisplayName,
} from "@/utils/email";
import { createEmailProvider } from "@/utils/email/provider";
import type { Logger } from "@/utils/logger";
import prisma from "@/utils/prisma";
import {
  BULK_LABEL_REMOVAL_THRESHOLD,
  BULK_LABEL_REMOVAL_WINDOW_MINUTES,
} from "@/utils/rule/record-label-removal-learning";
import { getSenderEmailStats } from "@/utils/sender-stats";
import {
  findAutoArchiveFilters,
  findNewsletterStatus,
  getEmailFilters,
  getNewsletterStatuses,
} from "@/utils/senders/filters";

export const MAX_ASSISTANT_SUGGESTIONS = 3;

const RULE_CORRECTION_WINDOW_DAYS = 14;
const RULE_CORRECTION_MIN_EMAILS = 3;
const RULE_CORRECTION_MAX_REMOVALS = 500;
const FOLLOW_UP_MIN_THREADS = 2;
// Older threads are unlikely to still get a reply, nudge or not.
const FOLLOW_UP_LOOKBACK_DAYS = 30;
// The Bulk Unsubscribe page's default range, so the card agrees with it.
const RARELY_READ_STATS_DAYS = 90;
const RARELY_READ_FRESH_STATS_DAYS = 30;
const RARELY_READ_MIN_SENDERS = 3;
const RARELY_READ_SNOOZE_DAYS = 30;

type AssistantSuggestion =
  | {
      type: "rule-corrections";
      ruleId: string;
      ruleName: string;
      emailCount: number;
      chatMessage: string;
    }
  | {
      type: "stop-asking";
      ruleId: string;
      ruleName: string;
      actionType: ActionType;
    }
  | {
      type: "repeated-task";
      id: string;
      title: string;
      observation: string;
      chatMessage: string;
    }
  | { type: "follow-up-reminders"; threadCount: number; draftsNudges: boolean }
  | { type: "rarely-read-senders"; topSender: string; senderCount: number }
  | { type: "morning-briefing" };

// Cards for the chat home page, built from what the app already records and
// the weekly look for repeated tasks in sent mail. "Not now" hides a card
// until new evidence arrives; each detector decides what counts as new.
export async function getAssistantSuggestions({
  emailAccountId,
  userId,
  logger,
  now = new Date(),
}: {
  emailAccountId: string;
  userId: string;
  logger: Logger;
  now?: Date;
}): Promise<AssistantSuggestion[]> {
  const [emailAccount, dismissals] = await Promise.all([
    prisma.emailAccount.findUnique({
      where: { id: emailAccountId },
      select: {
        followUpAwaitingReplyDays: true,
        followUpAutoDraftEnabled: true,
        account: { select: { provider: true } },
      },
    }),
    prisma.assistantSuggestionDismissal.findMany({
      where: { emailAccountId },
      select: { key: true, dismissedAt: true },
    }),
  ]);
  if (!emailAccount) return [];

  const dismissedAt = new Map(
    dismissals.map((dismissal) => [dismissal.key, dismissal.dismissedAt]),
  );

  const [
    ruleCorrections,
    stopAsking,
    repeatedTasks,
    followUpReminders,
    morningBriefing,
  ] = await Promise.all([
    getRuleCorrectionSuggestions({ emailAccountId, dismissedAt, now }),
    getStopAskingCards({ emailAccountId }),
    getRepeatedTaskSuggestions({ emailAccountId }),
    getFollowUpRemindersSuggestion({
      emailAccountId,
      emailAccount,
      dismissedAt: dismissedAt.get(
        getSuggestionDismissalKey({ type: "follow-up-reminders" }),
      ),
      now,
    }),
    getMorningBriefingSuggestion({
      emailAccountId,
      userId,
      dismissed: dismissedAt.has(
        getSuggestionDismissalKey({ type: "morning-briefing" }),
      ),
    }),
  ]);

  const leading = [
    ...ruleCorrections,
    ...stopAsking,
    ...repeatedTasks,
    ...followUpReminders,
  ];

  // Sender stats are the costliest check, so skip them when the cards ranked
  // above already fill the feed.
  const rarelyReadSenders =
    leading.length < MAX_ASSISTANT_SUGGESTIONS
      ? await getRarelyReadSendersSuggestion({
          emailAccountId,
          provider: emailAccount.account.provider,
          dismissedAt: dismissedAt.get(
            getSuggestionDismissalKey({ type: "rarely-read-senders" }),
          ),
          now,
          logger,
        }).catch((error) => {
          logger.warn("Skipping the rarely read senders suggestion", {
            error,
          });
          return [];
        })
      : [];

  return [...leading, ...rarelyReadSenders, ...morningBriefing].slice(
    0,
    MAX_ASSISTANT_SUGGESTIONS,
  );
}

// Removing a rule's label from several emails means the rule matches mail it
// shouldn't. A sweep across many emails at once means "stop labeling this"
// instead, as in the label-removal learning, so it doesn't count.
async function getRuleCorrectionSuggestions({
  emailAccountId,
  dismissedAt,
  now,
}: {
  emailAccountId: string;
  dismissedAt: Map<string, Date>;
  now: Date;
}): Promise<AssistantSuggestion[]> {
  const removals = await prisma.classificationFeedback.findMany({
    where: {
      emailAccountId,
      eventType: ClassificationFeedbackEventType.LABEL_REMOVED,
      createdAt: { gte: subDays(now, RULE_CORRECTION_WINDOW_DAYS) },
      rule: { enabled: true },
    },
    select: {
      ruleId: true,
      sender: true,
      messageId: true,
      createdAt: true,
      rule: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
    take: RULE_CORRECTION_MAX_REMOVALS,
  });

  return Object.values(groupBy(removals, (removal) => removal.ruleId))
    .flatMap((ruleRemovals) => {
      const [latest] = ruleRemovals;
      if (!latest) return [];

      const since = dismissedAt.get(
        getSuggestionDismissalKey({
          type: "rule-corrections",
          ruleId: latest.ruleId,
        }),
      );
      const corrections = withoutSweeps(ruleRemovals).filter(
        (removal) => !since || removal.createdAt > since,
      );
      const emailCount = new Set(
        corrections.map((removal) => removal.messageId),
      ).size;
      if (emailCount < RULE_CORRECTION_MIN_EMAILS) return [];

      return [
        {
          type: "rule-corrections" as const,
          ruleId: latest.ruleId,
          ruleName: latest.rule.name,
          emailCount,
          chatMessage: getRuleCorrectionChatMessage({
            ruleName: latest.rule.name,
            emailCount,
            senders: uniq(corrections.map((removal) => removal.sender)),
          }),
        },
      ];
    })
    .sort((a, b) => b.emailCount - a.emailCount);
}

async function getStopAskingCards({
  emailAccountId,
}: {
  emailAccountId: string;
}): Promise<AssistantSuggestion[]> {
  const suggestions = await getStopAskingSuggestions({ emailAccountId });
  return suggestions.map(({ ruleId, ruleName, actionType }) => ({
    type: "stop-asking",
    ruleId,
    ruleName,
    actionType,
  }));
}

// Found by the weekly look at sent mail, which replaces pending ones each
// time. Patterns with the most emails behind them come first.
async function getRepeatedTaskSuggestions({
  emailAccountId,
}: {
  emailAccountId: string;
}): Promise<AssistantSuggestion[]> {
  const patterns = await prisma.assistantPatternSuggestion.findMany({
    where: { emailAccountId, status: AssistantPatternSuggestionStatus.PENDING },
    select: {
      id: true,
      title: true,
      observation: true,
      ruleRequest: true,
      evidenceMessageIds: true,
    },
    orderBy: { id: "asc" },
  });

  return patterns
    .sort((a, b) => b.evidenceMessageIds.length - a.evidenceMessageIds.length)
    .map((pattern) => ({
      type: "repeated-task",
      id: pattern.id,
      title: pattern.title,
      observation: pattern.observation,
      chatMessage: `Create a rule: ${pattern.ruleRequest}`,
    }));
}

// Threads the user is waiting on, counted once each. After "Not now", the
// card returns once more threads pass the reminder delay. The reminder job
// only runs where the feature is enabled, so it isn't offered elsewhere.
async function getFollowUpRemindersSuggestion({
  emailAccountId,
  emailAccount,
  dismissedAt,
  now,
}: {
  emailAccountId: string;
  emailAccount: {
    followUpAwaitingReplyDays: number | null;
    followUpAutoDraftEnabled: boolean;
  };
  dismissedAt: Date | undefined;
  now: Date;
}): Promise<AssistantSuggestion[]> {
  if (
    !env.NEXT_PUBLIC_FOLLOW_UP_REMINDERS_ENABLED ||
    emailAccount.followUpAwaitingReplyDays !== null
  ) {
    return [];
  }

  const trackers = await prisma.threadTracker.findMany({
    where: {
      emailAccountId,
      type: ThreadTrackerType.AWAITING,
      resolved: false,
      sentAt: {
        gte: subDays(now, FOLLOW_UP_LOOKBACK_DAYS),
        lte: subDays(now, DEFAULT_FOLLOW_UP_DAYS),
      },
    },
    select: { threadId: true, sentAt: true },
    orderBy: { sentAt: "desc" },
  });

  const latestSentAtByThread = new Map<string, Date>();
  for (const tracker of trackers) {
    if (!latestSentAtByThread.has(tracker.threadId)) {
      latestSentAtByThread.set(tracker.threadId, tracker.sentAt);
    }
  }
  const threadCount = latestSentAtByThread.size;
  if (threadCount < FOLLOW_UP_MIN_THREADS) return [];

  if (dismissedAt) {
    const overdueAfterDismissal = subDays(dismissedAt, DEFAULT_FOLLOW_UP_DAYS);
    const newlyOverdue = [...latestSentAtByThread.values()].filter(
      (sentAt) => sentAt > overdueAfterDismissal,
    ).length;
    if (newlyOverdue < FOLLOW_UP_MIN_THREADS) return [];
  }

  return [
    {
      type: "follow-up-reminders",
      threadCount,
      draftsNudges:
        emailAccount.followUpAutoDraftEnabled &&
        !env.NEXT_PUBLIC_AUTO_DRAFT_DISABLED,
    },
  ];
}

// Uses the stats the Bulk Unsubscribe and Stats pages load. Stats with no
// recent mail describe an inbox that has moved on, so they don't count.
async function getRarelyReadSendersSuggestion({
  emailAccountId,
  provider,
  dismissedAt,
  now,
  logger,
}: {
  emailAccountId: string;
  provider: string;
  dismissedAt: Date | undefined;
  now: Date;
  logger: Logger;
}): Promise<AssistantSuggestion[]> {
  if (dismissedAt && dismissedAt > subDays(now, RARELY_READ_SNOOZE_DAYS)) {
    return [];
  }

  const recentEmail = await prisma.emailMessage.findFirst({
    where: {
      emailAccountId,
      date: { gte: subDays(now, RARELY_READ_FRESH_STATS_DAYS) },
    },
    select: { id: true },
  });
  if (!recentEmail) return [];

  const [senderStats, newsletterStatuses] = await Promise.all([
    getSenderEmailStats({
      emailAccountId,
      fromDate: subDays(now, RARELY_READ_STATS_DAYS).getTime(),
    }),
    getNewsletterStatuses({ emailAccountId }),
  ]);

  const candidates = senderStats.senders
    .map((stats) => {
      const email = canonicalizeEmailAddress(stats.from);
      return {
        email,
        name:
          getNewsletterSenderDisplayName({
            email,
            fromName: stats.fromName,
            minFromName: stats.minFromName,
            maxFromName: stats.fromName,
          }) || email,
        value: stats.count,
        readEmails: stats.readEmails,
        unsubscribeLink: stats.unsubscribeLink,
        status: findNewsletterStatus(newsletterStatuses, email),
      };
    })
    .filter(isUnsubscribeSuggestion);
  if (candidates.length < RARELY_READ_MIN_SENDERS) return [];

  // A sender a mail filter already archives is handled, as on the Bulk
  // Unsubscribe page.
  const emailProvider = await createEmailProvider({
    emailAccountId,
    provider,
    logger,
  });
  const filters = await getEmailFilters(emailProvider, logger);
  const senders = candidates
    .filter(
      (candidate) =>
        !findAutoArchiveFilters(filters, candidate.email, emailProvider).length,
    )
    .sort((a, b) => b.value - a.value);

  const [topSender] = senders;
  if (!topSender || senders.length < RARELY_READ_MIN_SENDERS) return [];

  return [
    {
      type: "rarely-read-senders",
      topSender: topSender.name,
      senderCount: senders.length,
    },
  ];
}

// Only for accounts that can run routines and haven't made one yet.
async function getMorningBriefingSuggestion({
  emailAccountId,
  userId,
  dismissed,
}: {
  emailAccountId: string;
  userId: string;
  dismissed: boolean;
}): Promise<AssistantSuggestion[]> {
  if (dismissed) return [];

  const [routineCount, routinesAllowed] = await Promise.all([
    prisma.automationJob.count({ where: { emailAccountId } }),
    canUseRoutines(userId),
  ]);
  if (routineCount > 0 || !routinesAllowed) return [];

  return [{ type: "morning-briefing" }];
}

function withoutSweeps<T extends { createdAt: Date }>(removals: T[]): T[] {
  const windowMs = BULK_LABEL_REMOVAL_WINDOW_MINUTES * 60_000;
  return removals.filter((removal) => {
    const nearby = removals.filter(
      (other) =>
        Math.abs(other.createdAt.getTime() - removal.createdAt.getTime()) <=
        windowMs,
    ).length;
    return nearby < BULK_LABEL_REMOVAL_THRESHOLD;
  });
}

function getRuleCorrectionChatMessage({
  ruleName,
  emailCount,
  senders,
}: {
  ruleName: string;
  emailCount: number;
  senders: string[];
}) {
  return `My "${ruleName}" rule labeled ${emailCount} emails in the last two weeks that I then unlabeled. They were from ${formatSenders(senders)}. Help me fix the rule so it stops matching emails like these.`;
}

function formatSenders(senders: string[]) {
  const [first, second, ...rest] = senders;
  if (!second) return first;
  if (!rest.length) return `${first} and ${second}`;
  return `${first}, ${second} and ${rest.length} ${rest.length === 1 ? "other" : "others"}`;
}
