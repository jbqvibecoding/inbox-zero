import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";
import { createTestLogger } from "@/__tests__/helpers";
import {
  ActionApprovalStatus,
  ThreadTrackerType,
} from "@/generated/prisma/enums";
import { getConnectedCalendarConnections } from "@/utils/calendar/event-provider";
import { fetchCalendarEventsInWindow } from "@/utils/calendar/fetch-events-in-window";
import type { EmailProvider } from "@/utils/email/types";
import type { ParsedMessage } from "@/utils/types";
import { gatherEmailRoutineContext, gatherRoutineContext } from "./context";

vi.mock("@/utils/prisma");
vi.mock("@/utils/calendar/event-provider", () => ({
  getConnectedCalendarConnections: vi.fn(),
}));
vi.mock("@/utils/calendar/fetch-events-in-window", () => ({
  fetchCalendarEventsInWindow: vi.fn(),
}));

const logger = createTestLogger();
const NOW = new Date("2026-12-16T16:00:00.000Z");

describe("gatherRoutineContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getConnectedCalendarConnections).mockResolvedValue([]);
    prisma.threadTracker.findMany.mockResolvedValue([]);
    prisma.executedAction.count.mockResolvedValue(0);
  });

  it("lists one message per open thread that needs a reply or a follow-up", async () => {
    prisma.threadTracker.findMany.mockImplementation((async (args: any) =>
      args.where.type === ThreadTrackerType.NEEDS_REPLY
        ? [
            { threadId: "t1", messageId: "m1" },
            { threadId: "t1", messageId: "m0" },
            { threadId: "t2", messageId: "m2" },
          ]
        : [{ threadId: "t3", messageId: "m3" }]) as any);
    const emailProvider = createEmailProvider({
      getMessagesBatch: vi.fn().mockResolvedValue([
        createMessage({ id: "m1", threadId: "t1", subject: "Contract" }),
        createMessage({ id: "m2", threadId: "t2", subject: "Invoice" }),
        createMessage({
          id: "m3",
          threadId: "t3",
          subject: "Budget",
          to: "sam@example.com",
        }),
      ]),
    });

    const context = await gatherRoutineContext({
      emailAccount: { id: "account-1", followUpAwaitingReplyDays: 5 },
      emailProvider,
      now: NOW,
      logger,
    });

    expect(emailProvider.getMessagesBatch).toHaveBeenCalledWith([
      "m1",
      "m2",
      "m3",
    ]);
    expect(context.needsReply?.map((m) => m.subject)).toEqual([
      "Contract",
      "Invoice",
    ]);
    expect(context.awaitingReply).toEqual([
      expect.objectContaining({ subject: "Budget", to: "sam@example.com" }),
    ]);

    const awaitingQuery = prisma.threadTracker.findMany.mock.calls.find(
      ([args]) => args?.where?.type === ThreadTrackerType.AWAITING,
    )?.[0];
    expect(awaitingQuery?.where).toMatchObject({
      emailAccountId: "account-1",
      resolved: false,
      sentAt: { lte: new Date("2026-12-11T16:00:00.000Z") },
    });
    expect(awaitingQuery?.orderBy).toEqual({ sentAt: "asc" });
  });

  it("treats threads waiting more than 3 days as overdue by default", async () => {
    await gatherRoutineContext({
      emailAccount: { id: "account-1", followUpAwaitingReplyDays: null },
      emailProvider: createEmailProvider(),
      now: NOW,
      logger,
    });

    const awaitingQuery = prisma.threadTracker.findMany.mock.calls.find(
      ([args]) => args?.where?.type === ThreadTrackerType.AWAITING,
    )?.[0];
    expect(awaitingQuery?.where?.sentAt).toEqual({
      lte: new Date("2026-12-13T16:00:00.000Z"),
    });
  });

  it("counts only approvals that can still be decided", async () => {
    prisma.executedAction.count.mockResolvedValue(3);

    const context = await gatherRoutineContext({
      emailAccount: { id: "account-1", followUpAwaitingReplyDays: null },
      emailProvider: createEmailProvider(),
      now: NOW,
      logger,
    });

    expect(context.pendingApprovals).toBe(3);
    expect(prisma.executedAction.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        approvalStatus: ActionApprovalStatus.PENDING,
        createdAt: { gte: expect.any(Date) },
        executedRule: { emailAccountId: "account-1" },
      }),
    });
  });

  it("keeps the other sources when one fails", async () => {
    vi.mocked(getConnectedCalendarConnections).mockResolvedValue([
      { id: "calendar-1" } as any,
    ]);
    vi.mocked(fetchCalendarEventsInWindow).mockResolvedValue({
      complete: true,
      events: [
        {
          id: "event-1",
          title: "Acme pricing call",
          startTime: new Date("2026-12-16T19:00:00.000Z"),
          endTime: new Date("2026-12-16T19:30:00.000Z"),
          attendees: [{ email: "dana@acme.com" }],
        },
      ],
    });
    const emailProvider = createEmailProvider({
      getInboxStats: vi.fn().mockRejectedValue(new Error("Gmail is down")),
    });

    const context = await gatherRoutineContext({
      emailAccount: { id: "account-1", followUpAwaitingReplyDays: null },
      emailProvider,
      now: NOW,
      logger,
    });

    expect(context.inbox).toBeNull();
    expect(context.recentInbox).toEqual([
      expect.objectContaining({ subject: "Newest" }),
    ]);
    expect(context.calendar).toEqual({
      connected: true,
      complete: true,
      events: [
        expect.objectContaining({
          title: "Acme pricing call",
          attendees: ["dana@acme.com"],
        }),
      ],
    });
  });

  it("reports no calendar without fetching when none is connected", async () => {
    const context = await gatherRoutineContext({
      emailAccount: { id: "account-1", followUpAwaitingReplyDays: null },
      emailProvider: createEmailProvider(),
      now: NOW,
      logger,
    });

    expect(context.calendar).toEqual({
      connected: false,
      complete: true,
      events: [],
    });
    expect(fetchCalendarEventsInWindow).not.toHaveBeenCalled();
  });
});

describe("gatherEmailRoutineContext", () => {
  const message = createMessage({
    id: "new",
    threadId: "renewal",
    subject: "Re: Renewal",
    textPlain: "Can you hold the old price?\n\nDana Lee\nHead of Ops, Acme",
    minute: 30,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getConnectedCalendarConnections).mockResolvedValue([]);
  });

  it("reads the email in full, and the rest of its thread in order without drafts", async () => {
    const context = await gather({
      getThreadMessages: vi.fn().mockResolvedValue([
        message,
        createMessage({ id: "second", textPlain: "Sure.", minute: 20 }),
        createMessage({
          id: "draft",
          textPlain: "Unfinished",
          minute: 25,
          labelIds: ["DRAFT"],
        }),
        createMessage({ id: "first", textPlain: "Hi Sam", minute: 10 }),
      ]),
    });

    expect(context.email).toMatchObject({
      messageId: "new",
      threadId: "renewal",
      subject: "Re: Renewal",
      content: "Can you hold the old price?\n\nDana Lee\nHead of Ops, Acme",
    });
    expect(context.thread?.map((email) => email.content)).toEqual([
      "Hi Sam",
      "Sure.",
    ]);
  });

  it("adds the last messages of other recent threads with the sender", async () => {
    const getThreadsWithParticipant = vi.fn().mockResolvedValue([
      { id: "renewal", messages: [message] },
      {
        id: "onboarding",
        messages: [
          createMessage({ id: "o1", textPlain: "Welcome", minute: 1 }),
          createMessage({ id: "o2", textPlain: "Thanks", minute: 2 }),
          createMessage({ id: "o3", textPlain: "All set", minute: 3 }),
        ],
      },
    ]);

    const context = await gather({ getThreadsWithParticipant });

    expect(getThreadsWithParticipant).toHaveBeenCalledWith(
      expect.objectContaining({ participantEmail: "dana@acme.com" }),
    );
    expect(context.senderHistory?.map((email) => email.content)).toEqual([
      "Thanks",
      "All set",
    ]);
  });

  it("still returns the email when nothing else can be loaded", async () => {
    vi.mocked(getConnectedCalendarConnections).mockRejectedValue(
      new Error("Database is down"),
    );

    const context = await gather({
      getThreadMessages: vi.fn().mockRejectedValue(new Error("Gmail is down")),
      getThreadsWithParticipant: vi
        .fn()
        .mockRejectedValue(new Error("Gmail is down")),
    });

    expect(context).toMatchObject({
      email: { messageId: "new" },
      thread: null,
      senderHistory: null,
      calendarConnected: false,
    });
  });

  function gather(overrides: Partial<EmailProvider>) {
    return gatherEmailRoutineContext({
      message,
      emailAccountId: "account-1",
      emailProvider: createEmailProvider(overrides),
      logger,
    });
  }
});

function createEmailProvider(overrides: Partial<EmailProvider> = {}) {
  return {
    getInboxStats: vi.fn().mockResolvedValue({ total: 12, unread: 4 }),
    getInboxMessages: vi
      .fn()
      .mockResolvedValue([createMessage({ id: "m9", subject: "Newest" })]),
    getMessagesBatch: vi.fn().mockResolvedValue([]),
    getThreadMessages: vi.fn().mockResolvedValue([]),
    getThreadsWithParticipant: vi.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as EmailProvider;
}

function createMessage({
  id,
  threadId = `${id}-thread`,
  subject = "Hello",
  to = "user@example.com",
  textPlain,
  minute = 0,
  labelIds,
}: {
  id: string;
  threadId?: string;
  subject?: string;
  to?: string;
  textPlain?: string;
  minute?: number;
  labelIds?: string[];
}) {
  return {
    id,
    threadId,
    snippet: `${subject} snippet`,
    textPlain,
    labelIds,
    date: "2026-12-15T10:00:00.000Z",
    internalDate: String(Date.UTC(2026, 11, 15, 10, minute)),
    headers: { from: "Dana Lee <dana@acme.com>", to, subject, date: "" },
  } as unknown as ParsedMessage;
}
