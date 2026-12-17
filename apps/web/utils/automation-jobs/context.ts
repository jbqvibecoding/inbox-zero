import uniqBy from "lodash/uniqBy";
import { ThreadTrackerType } from "@/generated/prisma/enums";
import { getPendingApprovalWhere } from "@/utils/action-approval.server";
import { getConnectedCalendarConnections } from "@/utils/calendar/event-provider";
import { fetchCalendarEventsInWindow } from "@/utils/calendar/fetch-events-in-window";
import { ONE_DAY_MS } from "@/utils/date";
import { getMessageTimestamp } from "@/utils/email/message-timestamp";
import type { EmailProvider } from "@/utils/email/types";
import type { Logger } from "@/utils/logger";
import prisma from "@/utils/prisma";
import { truncate } from "@/utils/string";
import type { ParsedMessage } from "@/utils/types";

const TRACKED_THREAD_LIMIT = 10;
const RECENT_INBOX_LIMIT = 8;
const MAX_EVENTS = 20;
const SNIPPET_LENGTH = 200;
const DEFAULT_AWAITING_REPLY_DAYS = 3;

export type RoutineMessage = ReturnType<typeof toRoutineMessage>;

// Each source is null when it could not be loaded, so the agent can say so
// instead of reporting that there is nothing.
export type RoutineContext = Awaited<ReturnType<typeof gatherRoutineContext>>;

export async function gatherRoutineContext({
  emailAccount,
  emailProvider,
  now,
  logger,
}: {
  emailAccount: { id: string; followUpAwaitingReplyDays: number | null };
  emailProvider: EmailProvider;
  now: Date;
  logger: Logger;
}) {
  const [calendar, trackedThreads, pendingApprovals, inbox, recentInbox] =
    await Promise.all([
      loadSource(
        "calendar",
        () => getCalendar({ emailAccountId: emailAccount.id, now, logger }),
        logger,
      ),
      loadSource(
        "tracked threads",
        () => getTrackedThreads({ emailAccount, emailProvider, now }),
        logger,
      ),
      loadSource(
        "pending approvals",
        () =>
          prisma.executedAction.count({
            where: getPendingApprovalWhere(emailAccount.id),
          }),
        logger,
      ),
      loadSource("inbox stats", () => emailProvider.getInboxStats(), logger),
      loadSource(
        "recent inbox",
        async () =>
          (await emailProvider.getInboxMessages(RECENT_INBOX_LIMIT)).map(
            toRoutineMessage,
          ),
        logger,
      ),
    ]);

  return {
    calendar,
    needsReply: trackedThreads?.needsReply ?? null,
    awaitingReply: trackedThreads?.awaitingReply ?? null,
    pendingApprovals,
    inbox,
    recentInbox,
  };
}

async function getCalendar({
  emailAccountId,
  now,
  logger,
}: {
  emailAccountId: string;
  now: Date;
  logger: Logger;
}) {
  const connections = await getConnectedCalendarConnections(emailAccountId);
  if (connections.length === 0) {
    return { connected: false, complete: true, events: [] };
  }

  const { events, complete } = await fetchCalendarEventsInWindow({
    connections,
    emailAccountId,
    timeMin: now,
    timeMax: new Date(now.getTime() + ONE_DAY_MS),
    maxResultsPerProvider: MAX_EVENTS,
    logger,
  });

  return {
    connected: true,
    complete,
    events: events
      .filter((event) => !event.userDeclined)
      .slice(0, MAX_EVENTS)
      .map((event) => ({
        title: event.title,
        startTime: event.startTime,
        endTime: event.endTime,
        location: event.location ?? null,
        attendees: event.attendees.map((attendee) => attendee.email),
      })),
  };
}

async function getTrackedThreads({
  emailAccount,
  emailProvider,
  now,
}: {
  emailAccount: { id: string; followUpAwaitingReplyDays: number | null };
  emailProvider: EmailProvider;
  now: Date;
}) {
  const awaitingDays =
    emailAccount.followUpAwaitingReplyDays ?? DEFAULT_AWAITING_REPLY_DAYS;

  // A thread can hold several open trackers, so read extra and keep one each.
  const [needsReplyTrackers, awaitingTrackers] = await Promise.all([
    prisma.threadTracker.findMany({
      where: {
        emailAccountId: emailAccount.id,
        type: ThreadTrackerType.NEEDS_REPLY,
        resolved: false,
      },
      orderBy: { sentAt: "desc" },
      take: TRACKED_THREAD_LIMIT * 2,
      select: { threadId: true, messageId: true },
    }),
    prisma.threadTracker.findMany({
      where: {
        emailAccountId: emailAccount.id,
        type: ThreadTrackerType.AWAITING,
        resolved: false,
        sentAt: { lte: new Date(now.getTime() - awaitingDays * ONE_DAY_MS) },
      },
      orderBy: { sentAt: "asc" },
      take: TRACKED_THREAD_LIMIT * 2,
      select: { threadId: true, messageId: true },
    }),
  ]);

  const needsReply = uniqBy(needsReplyTrackers, "threadId").slice(
    0,
    TRACKED_THREAD_LIMIT,
  );
  const awaiting = uniqBy(awaitingTrackers, "threadId").slice(
    0,
    TRACKED_THREAD_LIMIT,
  );
  const messageIds = [...needsReply, ...awaiting].map((t) => t.messageId);
  if (messageIds.length === 0) return { needsReply: [], awaitingReply: [] };

  const messages = await emailProvider.getMessagesBatch(messageIds);
  const messagesById = new Map(
    messages.map((message) => [message.id, toRoutineMessage(message)]),
  );

  return {
    needsReply: needsReply.flatMap((t) => messagesById.get(t.messageId) ?? []),
    awaitingReply: awaiting.flatMap((t) => messagesById.get(t.messageId) ?? []),
  };
}

function toRoutineMessage(message: ParsedMessage) {
  const timestamp = getMessageTimestamp(message);

  return {
    messageId: message.id,
    threadId: message.threadId,
    externalUrl: message.externalUrl ?? null,
    from: message.headers.from,
    to: message.headers.to,
    subject: message.headers.subject,
    snippet: truncate(message.snippet ?? "", SNIPPET_LENGTH),
    date: timestamp ? new Date(timestamp) : null,
  };
}

async function loadSource<T>(
  source: string,
  load: () => Promise<T>,
  logger: Logger,
): Promise<T | null> {
  try {
    return await load();
  } catch (error) {
    logger.warn("Could not load routine context", { source, error });
    return null;
  }
}
