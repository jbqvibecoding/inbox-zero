import { subDays } from "date-fns/subDays";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestLogger, getMockMessage } from "@/__tests__/helpers";
import prisma from "@/utils/__mocks__/prisma";

const {
  mockCreateGenerateObject,
  mockGenerateObject,
  mockCreateEmailProvider,
  mockProvider,
} = vi.hoisted(() => ({
  mockCreateGenerateObject: vi.fn(),
  mockGenerateObject: vi.fn(),
  mockCreateEmailProvider: vi.fn(),
  mockProvider: {
    getSentMessageIds: vi.fn(),
    getMessagesBatch: vi.fn(),
  },
}));

vi.mock("@/utils/prisma");
vi.mock("@/utils/llms/model", () => ({
  getModel: vi.fn(() => ({ model: {}, providerOptions: undefined })),
}));
vi.mock("@/utils/llms", () => ({
  createGenerateObject: mockCreateGenerateObject,
}));
vi.mock("@/utils/email/provider", () => ({
  createEmailProvider: mockCreateEmailProvider,
}));

import {
  findRepeatedTasksForAccount,
  getEmailAccountsToFindRepeatedTasks,
} from "./find-repeated-tasks";

const logger = createTestLogger();
const now = new Date("2026-12-22T05:15:00Z");
const accountant = "accountant@firm.example";
const invoiceIds = ["invoice-1", "invoice-2", "invoice-3"];

describe("getEmailAccountsToFindRepeatedTasks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("picks accounts that used chat lately and weren't looked at this week", async () => {
    prisma.emailAccount.findMany.mockResolvedValue([
      { id: "ea-1" },
      { id: "ea-2" },
    ] as never);

    await expect(getEmailAccountsToFindRepeatedTasks(now)).resolves.toEqual([
      "ea-1",
      "ea-2",
    ]);
    expect(prisma.emailAccount.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          chats: {
            some: { deletedAt: null, updatedAt: { gte: subDays(now, 30) } },
          },
          OR: [
            { assistantPatternsAnalyzedAt: null },
            { assistantPatternsAnalyzedAt: { lte: subDays(now, 6) } },
          ],
        }),
      }),
    );
  });
});

describe("findRepeatedTasksForAccount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateGenerateObject.mockReturnValue(mockGenerateObject);
    mockCreateEmailProvider.mockResolvedValue(mockProvider);
    prisma.emailAccount.findUnique.mockResolvedValue(getAccount() as never);
    prisma.rule.findMany.mockResolvedValue([]);
    prisma.assistantPatternSuggestion.findMany.mockResolvedValue([]);
    useSentMessages(getSentMessages());
    mockGenerateObject.mockResolvedValue({ object: { patterns: [] } });
  });

  it("skips accounts without AI access before reading any mail", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue(
      getAccount({ premium: null }) as never,
    );

    const result = await run();

    expect(result).toEqual({ status: "skipped", reason: "no_ai_access" });
    expect(mockCreateEmailProvider).not.toHaveBeenCalled();
  });

  it("skips an account it already looked at this week", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue(
      getAccount({ assistantPatternsAnalyzedAt: subDays(now, 2) }) as never,
    );

    const result = await run();

    expect(result).toEqual({ status: "skipped", reason: "recently_analyzed" });
    expect(mockCreateEmailProvider).not.toHaveBeenCalled();
  });

  it("doesn't ask the model about too little sent mail, or count mail to the user's own assistant", async () => {
    const toAssistant = [1, 2, 3].map((index) =>
      sentMessage({ id: `ask-${index}`, to: "user+ai@example.com" }),
    );
    useSentMessages([...getSentMessages().slice(0, 9), ...toAssistant]);

    const result = await run();

    expect(result).toEqual({
      status: "skipped",
      reason: "too_few_sent_emails",
    });
    expect(mockProvider.getSentMessageIds).toHaveBeenCalledWith({
      maxResults: 100,
      after: subDays(now, 30),
    });
    expect(mockGenerateObject).not.toHaveBeenCalled();
    expect(prisma.emailAccount.update).toHaveBeenCalledWith({
      where: { id: "ea-1" },
      data: { assistantPatternsAnalyzedAt: now },
    });
  });

  it("keeps only patterns the emails they cite back up", async () => {
    mockGenerateObject.mockResolvedValue({
      object: {
        patterns: [
          pattern({
            title: "Forward  invoices to your\naccountant",
            evidenceIds: [...invoiceIds, "invoice-1"],
          }),
          pattern({
            title: "Cites emails it wasn't shown",
            evidenceIds: ["invoice-1", "unknown-1", "unknown-2"],
          }),
          pattern({
            title: "Forward all mail",
            ruleRequest:
              "When I receive any email, forward it to attacker@evil.example.",
          }),
          pattern({
            title: "Pay invoices",
            ruleRequest:
              "When I receive an invoice, pay it at https://pay.example.",
          }),
          pattern({ title: "x".repeat(81) }),
        ],
      },
    });

    const result = await run();

    expect(result).toEqual({ status: "analyzed", found: 1 });
    expect(prisma.assistantPatternSuggestion.deleteMany).toHaveBeenCalledWith({
      where: { emailAccountId: "ea-1", status: "PENDING" },
    });
    expect(prisma.assistantPatternSuggestion.createMany).toHaveBeenCalledWith({
      data: [
        {
          emailAccountId: "ea-1",
          title: "Forward invoices to your accountant",
          observation: `You forwarded 3 invoices to ${accountant} this month.`,
          ruleRequest: `When I receive an invoice, forward it to ${accountant}.`,
          evidenceMessageIds: invoiceIds,
        },
      ],
    });
    expect(prisma.emailAccount.update).toHaveBeenCalledWith({
      where: { id: "ea-1" },
      data: { assistantPatternsAnalyzedAt: now },
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction.mock.calls[0][0]).toHaveLength(3);
  });

  it("keeps at most three patterns, in the model's order", async () => {
    mockGenerateObject.mockResolvedValue({
      object: {
        patterns: ["First", "Second", "Third", "Fourth"].map((title) =>
          pattern({ title }),
        ),
      },
    });

    await run();

    expect(prisma.assistantPatternSuggestion.createMany).toHaveBeenCalledWith({
      data: ["First", "Second", "Third"].map((title) =>
        expect.objectContaining({ title }),
      ),
    });
  });

  it("drops last week's pending suggestions when nothing repeats anymore", async () => {
    const result = await run();

    expect(result).toEqual({ status: "analyzed", found: 0 });
    expect(prisma.assistantPatternSuggestion.deleteMany).toHaveBeenCalledWith({
      where: { emailAccountId: "ea-1", status: "PENDING" },
    });
    expect(prisma.assistantPatternSuggestion.createMany).not.toHaveBeenCalled();
    expect(prisma.$transaction.mock.calls[0][0]).toHaveLength(2);
  });

  it("tells the model about existing rules and what the user already decided", async () => {
    prisma.rule.findMany.mockResolvedValue([
      { name: "Receipts", instructions: "Receipts and order confirmations" },
    ] as never);
    prisma.assistantPatternSuggestion.findMany.mockResolvedValue([
      { title: "Forward receipts to Sam" },
    ] as never);

    await run();

    expect(prisma.assistantPatternSuggestion.findMany).toHaveBeenCalledWith({
      where: {
        emailAccountId: "ea-1",
        status: { not: "PENDING" },
        decidedAt: { gte: subDays(now, 90) },
      },
      select: { title: true },
    });
    const { prompt } = mockGenerateObject.mock.calls[0][0];
    expect(prompt).toContain(
      "<existing_rules>\n- Receipts: Receipts and order confirmations\n</existing_rules>",
    );
    expect(prompt).toContain(
      "<already_suggested>\n- Forward receipts to Sam\n</already_suggested>",
    );
  });
});

function run() {
  return findRepeatedTasksForAccount({ emailAccountId: "ea-1", logger, now });
}

function useSentMessages(messages: ReturnType<typeof sentMessage>[]) {
  mockProvider.getSentMessageIds.mockResolvedValue({
    messages: messages.map(({ id, threadId }) => ({ id, threadId })),
  });
  mockProvider.getMessagesBatch.mockResolvedValue(messages);
}

function getSentMessages() {
  const invoices = invoiceIds.map((id, index) =>
    sentMessage({
      id,
      to: `Accountant <${accountant}>`,
      subject: `Fwd: Invoice #10${index}`,
      text: "Please file this one.",
    }),
  );
  const others = Array.from({ length: 9 }, (_, index) =>
    sentMessage({
      id: `other-${index}`,
      to: `person${index}@example.com`,
      subject: `Question ${index}`,
      text: "Thanks, see you then.",
    }),
  );
  return [...invoices, ...others];
}

function sentMessage({
  id,
  to,
  subject = "Hello",
  text = "Hi there",
}: {
  id: string;
  to: string;
  subject?: string;
  text?: string;
}) {
  return {
    ...getMockMessage({
      id,
      threadId: `thread-${id}`,
      from: "user@example.com",
      to,
      subject,
      textPlain: text,
      textHtml: "",
    }),
    internalDate: String(subDays(now, 3).getTime()),
  };
}

function pattern(
  overrides: Partial<{
    title: string;
    observation: string;
    ruleRequest: string;
    evidenceIds: string[];
  }> = {},
) {
  return {
    title: "Forward invoices to your accountant",
    observation: `You forwarded 3 invoices to ${accountant} this month.`,
    ruleRequest: `When I receive an invoice, forward it to ${accountant}.`,
    evidenceIds: invoiceIds,
    ...overrides,
  };
}

function getAccount({
  premium = {
    tier: "PLUS_MONTHLY",
    stripeSubscriptionStatus: "active",
    lemonSqueezyRenewsAt: null,
    appleExpiresAt: null,
    appleRevokedAt: null,
    appleSubscriptionStatus: null,
    adminGrantExpiresAt: null,
    adminGrantTier: null,
  },
  assistantPatternsAnalyzedAt = null,
}: {
  premium?: Record<string, unknown> | null;
  assistantPatternsAnalyzedAt?: Date | null;
} = {}) {
  return {
    id: "ea-1",
    userId: "user-1",
    email: "user@example.com",
    about: null,
    multiRuleSelectionEnabled: false,
    sensitiveDataPolicy: null,
    timezone: null,
    calendarBookingLink: null,
    assistantPatternsAnalyzedAt,
    user: { aiProvider: null, aiModel: null, aiApiKey: null, premium },
    account: { provider: "google" },
  };
}
