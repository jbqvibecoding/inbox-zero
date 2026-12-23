import { beforeEach, describe, expect, it, vi } from "vitest";
import { subDays } from "date-fns/subDays";
import { createTestLogger } from "@/__tests__/helpers";
import { ActionType } from "@/generated/prisma/enums";
import { getStopAskingSuggestions } from "@/utils/action-approval.server";
import prisma from "@/utils/__mocks__/prisma";
import { canUseRoutines } from "@/utils/automation-jobs/routines";
import { createEmailProvider } from "@/utils/email/provider";
import { getSenderEmailStats } from "@/utils/sender-stats";
import { getAssistantSuggestions } from "./get-assistant-suggestions";

const mockEnv = vi.hoisted(() => ({ followUpRemindersEnabled: true }));

vi.mock("@/utils/prisma");
vi.mock("@/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/env")>();
  return {
    env: {
      ...actual.env,
      get NEXT_PUBLIC_FOLLOW_UP_REMINDERS_ENABLED() {
        return mockEnv.followUpRemindersEnabled;
      },
    },
  };
});
vi.mock("@/utils/action-approval.server", () => ({
  getStopAskingSuggestions: vi.fn(),
}));
vi.mock("@/utils/automation-jobs/routines", () => ({
  canUseRoutines: vi.fn(),
}));
vi.mock("@/utils/email/provider", () => ({
  createEmailProvider: vi.fn(),
}));
vi.mock("@/utils/sender-stats", () => ({
  getSenderEmailStats: vi.fn(),
}));

const logger = createTestLogger();
const now = new Date("2026-12-22T12:00:00.000Z");
const getFiltersList = vi.fn();

describe("getAssistantSuggestions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEnv.followUpRemindersEnabled = true;
    prisma.emailAccount.findUnique.mockResolvedValue({
      followUpAwaitingReplyDays: 3,
      followUpAutoDraftEnabled: true,
      account: { provider: "google" },
    } as never);
    prisma.assistantSuggestionDismissal.findMany.mockResolvedValue([]);
    prisma.classificationFeedback.findMany.mockResolvedValue([]);
    prisma.threadTracker.findMany.mockResolvedValue([]);
    prisma.emailMessage.findFirst.mockResolvedValue(null);
    prisma.newsletter.findMany.mockResolvedValue([]);
    prisma.automationJob.count.mockResolvedValue(1);
    prisma.assistantPatternSuggestion.findMany.mockResolvedValue([]);
    vi.mocked(getStopAskingSuggestions).mockResolvedValue([]);
    vi.mocked(canUseRoutines).mockResolvedValue(true);
    vi.mocked(getSenderEmailStats).mockResolvedValue({
      senders: [],
      nextCursor: null,
    });
    getFiltersList.mockResolvedValue([]);
    vi.mocked(createEmailProvider).mockResolvedValue({
      name: "google",
      getFiltersList,
    } as never);
  });

  describe("a rule the user keeps correcting", () => {
    it("asks the chat to fix the rule, naming the senders", async () => {
      prisma.classificationFeedback.findMany.mockResolvedValue(
        removals([
          { sender: "orders@shop.example", hoursAgo: 2 },
          { sender: "orders@shop.example", hoursAgo: 30 },
          { sender: "receipts@store.example", hoursAgo: 60 },
          { sender: "billing@app.example", hoursAgo: 90 },
        ]),
      );

      const [suggestion] = await getSuggestions();

      expect(suggestion).toEqual({
        type: "rule-corrections",
        ruleId: "rule-1",
        ruleName: "Newsletters",
        emailCount: 4,
        chatMessage:
          'My "Newsletters" rule labeled 4 emails in the last two weeks that I then unlabeled. They were from orders@shop.example, receipts@store.example and 1 other. Help me fix the rule so it stops matching emails like these.',
      });
      expect(prisma.classificationFeedback.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            emailAccountId: "account-1",
            eventType: "LABEL_REMOVED",
            createdAt: { gte: new Date("2026-12-08T12:00:00.000Z") },
            rule: { enabled: true },
          }),
        }),
      );
    });

    it("waits for a third email", async () => {
      prisma.classificationFeedback.findMany.mockResolvedValue(
        removals([
          { sender: "orders@shop.example", hoursAgo: 2 },
          { sender: "orders@shop.example", hoursAgo: 30 },
        ]),
      );

      expect(await getSuggestions()).toEqual([]);
    });

    it("ignores a sweep that strips the label from many emails at once", async () => {
      const sweep = Array.from({ length: 12 }, (_, index) => ({
        sender: `sender${index}@example.com`,
        hoursAgo: 5 + index / 60,
      }));
      prisma.classificationFeedback.findMany.mockResolvedValue(
        removals([...sweep, { sender: "one@example.com", hoursAgo: 40 }]),
      );

      expect(await getSuggestions()).toEqual([]);
    });

    it("after Not now, counts only removals that came later", async () => {
      prisma.assistantSuggestionDismissal.findMany.mockResolvedValue([
        { key: "rule-corrections:rule-1", dismissedAt: hoursAgo(50) },
      ] as never);
      prisma.classificationFeedback.findMany.mockResolvedValue(
        removals([
          { sender: "a@example.com", hoursAgo: 2 },
          { sender: "b@example.com", hoursAgo: 10 },
          { sender: "c@example.com", hoursAgo: 60 },
          { sender: "d@example.com", hoursAgo: 70 },
        ]),
      );

      expect(await getSuggestions()).toEqual([]);

      prisma.classificationFeedback.findMany.mockResolvedValue(
        removals([
          { sender: "a@example.com", hoursAgo: 2 },
          { sender: "b@example.com", hoursAgo: 10 },
          { sender: "e@example.com", hoursAgo: 20 },
          { sender: "c@example.com", hoursAgo: 60 },
        ]),
      );

      expect(await getSuggestions()).toEqual([
        expect.objectContaining({ type: "rule-corrections", emailCount: 3 }),
      ]);
    });
  });

  describe("follow-up reminders", () => {
    beforeEach(() => {
      prisma.emailAccount.findUnique.mockResolvedValue({
        followUpAwaitingReplyDays: null,
        followUpAutoDraftEnabled: true,
        account: { provider: "google" },
      } as never);
    });

    it("counts each thread waiting on a reply once", async () => {
      prisma.threadTracker.findMany.mockResolvedValue([
        { threadId: "thread-1", sentAt: hoursAgo(80) },
        { threadId: "thread-1", sentAt: hoursAgo(200) },
        { threadId: "thread-2", sentAt: hoursAgo(100) },
      ] as never);

      expect(await getSuggestions()).toEqual([
        { type: "follow-up-reminders", threadCount: 2, draftsNudges: true },
      ]);
      expect(prisma.threadTracker.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            emailAccountId: "account-1",
            type: "AWAITING",
            resolved: false,
            sentAt: {
              gte: new Date("2026-11-22T12:00:00.000Z"),
              lte: new Date("2026-12-19T12:00:00.000Z"),
            },
          },
        }),
      );
    });

    it("doesn't suggest them when they're already on", async () => {
      prisma.emailAccount.findUnique.mockResolvedValue({
        followUpAwaitingReplyDays: 3,
        followUpAutoDraftEnabled: true,
        account: { provider: "google" },
      } as never);
      prisma.threadTracker.findMany.mockResolvedValue([
        { threadId: "thread-1", sentAt: hoursAgo(80) },
        { threadId: "thread-2", sentAt: hoursAgo(100) },
      ] as never);

      expect(await getSuggestions()).toEqual([]);
      expect(prisma.threadTracker.findMany).not.toHaveBeenCalled();
    });

    it("isn't offered where the reminder job doesn't run", async () => {
      mockEnv.followUpRemindersEnabled = false;
      prisma.threadTracker.findMany.mockResolvedValue([
        { threadId: "thread-1", sentAt: hoursAgo(80) },
        { threadId: "thread-2", sentAt: hoursAgo(100) },
      ] as never);

      expect(await getSuggestions()).toEqual([]);
    });

    it("after Not now, returns once two more threads pass three days", async () => {
      prisma.assistantSuggestionDismissal.findMany.mockResolvedValue([
        { key: "follow-up-reminders", dismissedAt: hoursAgo(48) },
      ] as never);
      // Overdue once its sent time is three days old: after the dismissal
      // only if it was sent less than five days ago.
      prisma.threadTracker.findMany.mockResolvedValue([
        { threadId: "thread-1", sentAt: hoursAgo(80) },
        { threadId: "thread-2", sentAt: hoursAgo(130) },
      ] as never);

      expect(await getSuggestions()).toEqual([]);

      prisma.threadTracker.findMany.mockResolvedValue([
        { threadId: "thread-1", sentAt: hoursAgo(80) },
        { threadId: "thread-2", sentAt: hoursAgo(110) },
        { threadId: "thread-3", sentAt: hoursAgo(130) },
      ] as never);

      expect(await getSuggestions()).toEqual([
        { type: "follow-up-reminders", threadCount: 3, draftsNudges: true },
      ]);
    });
  });

  describe("senders the user rarely reads", () => {
    beforeEach(() => {
      prisma.emailMessage.findFirst.mockResolvedValue({
        id: "message-1",
      } as never);
      vi.mocked(getSenderEmailStats).mockResolvedValue({
        senders: [
          sender("deals@shop.example", "Shop Deals", 12),
          sender("news@paper.example", "", 30),
          sender("digest@forum.example", "Forum", 6),
          sender("friend@example.com", "Friend", 20, { readEmails: 20 }),
        ],
        nextCursor: null,
      });
    });

    it("names the biggest sender and counts the rest", async () => {
      expect(await getSuggestions()).toEqual([
        {
          type: "rarely-read-senders",
          topSender: "news@paper.example",
          senderCount: 3,
        },
      ]);
      expect(getSenderEmailStats).toHaveBeenCalledWith({
        emailAccountId: "account-1",
        fromDate: subDays(now, 90).getTime(),
      });
    });

    it("leaves out senders the user already handled", async () => {
      vi.mocked(getSenderEmailStats).mockResolvedValue({
        senders: [
          sender("deals@shop.example", "Shop Deals", 12),
          sender("news@paper.example", "", 30),
          sender("digest@forum.example", "Forum", 6),
          sender("promo@brand.example", "Brand", 8),
        ],
        nextCursor: null,
      });
      prisma.newsletter.findMany.mockResolvedValue([
        { email: "news@paper.example", status: "UNSUBSCRIBED" },
      ] as never);
      getFiltersList.mockResolvedValue([
        {
          id: "filter-1",
          criteria: { from: "deals@shop.example" },
          action: { removeLabelIds: ["INBOX"] },
        },
      ]);

      expect(await getSuggestions()).toEqual([]);
    });

    it("skips the stats when no mail was loaded in the last month", async () => {
      prisma.emailMessage.findFirst.mockResolvedValue(null);

      expect(await getSuggestions()).toEqual([]);
      expect(getSenderEmailStats).not.toHaveBeenCalled();
    });

    it("stays hidden for 30 days after Not now", async () => {
      prisma.assistantSuggestionDismissal.findMany.mockResolvedValue([
        { key: "rarely-read-senders", dismissedAt: hoursAgo(24 * 29) },
      ] as never);

      expect(await getSuggestions()).toEqual([]);

      prisma.assistantSuggestionDismissal.findMany.mockResolvedValue([
        { key: "rarely-read-senders", dismissedAt: hoursAgo(24 * 31) },
      ] as never);

      expect(await getSuggestions()).toEqual([
        expect.objectContaining({ type: "rarely-read-senders" }),
      ]);
    });

    it("drops only this card when the mailbox can't be reached", async () => {
      vi.mocked(createEmailProvider).mockRejectedValue(
        new Error("invalid_grant"),
      );
      prisma.automationJob.count.mockResolvedValue(0);

      expect(await getSuggestions()).toEqual([{ type: "morning-briefing" }]);
    });
  });

  describe("repeated tasks found in sent mail", () => {
    it("offers to create the rule, best-backed first, ahead of follow-up reminders", async () => {
      prisma.emailAccount.findUnique.mockResolvedValue({
        followUpAwaitingReplyDays: null,
        followUpAutoDraftEnabled: true,
        account: { provider: "google" },
      } as never);
      prisma.threadTracker.findMany.mockResolvedValue([
        { threadId: "thread-1", sentAt: hoursAgo(80) },
        { threadId: "thread-2", sentAt: hoursAgo(100) },
      ] as never);
      prisma.assistantPatternSuggestion.findMany.mockResolvedValue([
        {
          id: "pattern-1",
          title: "Send the weekly report",
          observation: "You sent the weekly report to your team 3 times.",
          ruleRequest: "Remind me to send the weekly report every Friday.",
          evidenceMessageIds: ["report-1", "report-2", "report-3"],
        },
        {
          id: "pattern-2",
          title: "Forward invoices to your accountant",
          observation:
            "You forwarded 5 invoices to accountant@firm.example this month.",
          ruleRequest:
            "When I receive an invoice, forward it to accountant@firm.example.",
          evidenceMessageIds: ["i-1", "i-2", "i-3", "i-4", "i-5"],
        },
      ] as never);

      expect(await getSuggestions()).toEqual([
        {
          type: "repeated-task",
          id: "pattern-2",
          title: "Forward invoices to your accountant",
          observation:
            "You forwarded 5 invoices to accountant@firm.example this month.",
          chatMessage:
            "Create a rule: When I receive an invoice, forward it to accountant@firm.example.",
        },
        {
          type: "repeated-task",
          id: "pattern-1",
          title: "Send the weekly report",
          observation: "You sent the weekly report to your team 3 times.",
          chatMessage:
            "Create a rule: Remind me to send the weekly report every Friday.",
        },
        { type: "follow-up-reminders", threadCount: 2, draftsNudges: true },
      ]);
      expect(prisma.assistantPatternSuggestion.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { emailAccountId: "account-1", status: "PENDING" },
        }),
      );
    });
  });

  describe("the morning briefing", () => {
    it("is suggested to an account that can run routines and has none", async () => {
      prisma.automationJob.count.mockResolvedValue(0);

      expect(await getSuggestions()).toEqual([{ type: "morning-briefing" }]);
    });

    it("isn't suggested without routine access or after Not now", async () => {
      prisma.automationJob.count.mockResolvedValue(0);
      vi.mocked(canUseRoutines).mockResolvedValue(false);

      expect(await getSuggestions()).toEqual([]);

      vi.mocked(canUseRoutines).mockResolvedValue(true);
      prisma.assistantSuggestionDismissal.findMany.mockResolvedValue([
        { key: "morning-briefing", dismissedAt: hoursAgo(24 * 365) },
      ] as never);

      expect(await getSuggestions()).toEqual([]);
    });
  });

  it("shows the three most useful cards and skips the sender stats once they're full", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue({
      followUpAwaitingReplyDays: null,
      followUpAutoDraftEnabled: false,
      account: { provider: "google" },
    } as never);
    prisma.automationJob.count.mockResolvedValue(0);
    prisma.emailMessage.findFirst.mockResolvedValue({
      id: "message-1",
    } as never);
    prisma.threadTracker.findMany.mockResolvedValue([
      { threadId: "thread-1", sentAt: hoursAgo(80) },
      { threadId: "thread-2", sentAt: hoursAgo(100) },
    ] as never);
    vi.mocked(getStopAskingSuggestions).mockResolvedValue([
      {
        ruleId: "rule-2",
        ruleName: "Receipts",
        actionType: ActionType.FORWARD,
        integrationName: null,
      },
    ]);
    prisma.classificationFeedback.findMany.mockResolvedValue(
      removals([
        { sender: "a@example.com", hoursAgo: 2 },
        { sender: "b@example.com", hoursAgo: 10 },
        { sender: "c@example.com", hoursAgo: 20 },
      ]),
    );

    expect(
      (await getSuggestions()).map((suggestion) => suggestion.type),
    ).toEqual(["rule-corrections", "stop-asking", "follow-up-reminders"]);
    expect(getSenderEmailStats).not.toHaveBeenCalled();
  });
});

function getSuggestions() {
  return getAssistantSuggestions({
    emailAccountId: "account-1",
    userId: "user-1",
    logger,
    now,
  });
}

function hoursAgo(hours: number) {
  return new Date(now.getTime() - hours * 60 * 60 * 1000);
}

function removals(items: { sender: string; hoursAgo: number }[]) {
  return items.map((item, index) => ({
    ruleId: "rule-1",
    sender: item.sender,
    messageId: `message-${index}`,
    createdAt: hoursAgo(item.hoursAgo),
    rule: { name: "Newsletters" },
  })) as never;
}

function sender(
  from: string,
  fromName: string,
  count: number,
  { readEmails = 0 }: { readEmails?: number } = {},
) {
  return {
    from,
    fromName,
    minFromName: fromName,
    count,
    inboxEmails: count,
    readEmails,
    unsubscribeLink: `https://${from.split("@")[1]}/unsubscribe`,
    lastEmailAt: null,
  };
}
