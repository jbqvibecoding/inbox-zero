import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestLogger } from "@/__tests__/helpers";
import type {
  RoutineContext,
  RoutineMessage,
} from "@/utils/automation-jobs/context";
import type { EmailAccountWithAI } from "@/utils/llms/types";
import { aiRunRoutine } from "./run-routine";

const { mockGenerateText } = vi.hoisted(() => ({
  mockGenerateText: vi.fn(),
}));

vi.mock("@/utils/llms", () => ({
  createGenerateText: vi.fn(() => mockGenerateText),
}));
vi.mock("@/utils/llms/model", () => ({
  getModel: vi.fn(() => ({
    provider: "openai",
    modelName: "test-model",
    model: {},
    fallbackModels: [],
    hasUserApiKey: false,
  })),
}));
vi.mock("@/utils/ai/assistant/chat-inbox-tools", () => ({
  searchInboxTool: vi.fn(() => ({ description: "searchInbox" })),
  readEmailTool: vi.fn(() => ({ description: "readEmail" })),
}));
vi.mock("@/utils/ai/assistant/chat-calendar-tools", () => ({
  getCalendarEventsTool: vi.fn(() => ({ description: "getCalendarEvents" })),
}));

const logger = createTestLogger();
const now = new Date("2026-12-16T16:00:00Z");

const emailAccount = {
  id: "email-account-1",
  userId: "user-1",
  email: "user@example.com",
  name: "Sam",
  about: null,
  timezone: "America/Los_Angeles",
  account: { provider: "google" },
  user: { aiProvider: null, aiModel: null, aiApiKey: null },
} as unknown as EmailAccountWithAI & { name: string | null };

describe("aiRunRoutine", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("offers calendar lookups only when a calendar is connected", async () => {
    mockGenerateText.mockResolvedValue({ steps: [] });

    await runRoutine(
      createContext({
        calendar: {
          connected: true,
          complete: true,
          events: [
            {
              title: "Design review",
              startTime: new Date("2026-12-16T18:00:00Z"),
              endTime: new Date("2026-12-16T18:30:00Z"),
              location: null,
              attendees: ["ana@example.com"],
            },
          ],
        },
      }),
    );
    await runRoutine(createContext());

    const [connected, notConnected] = mockGenerateText.mock.calls.map(
      ([options]) => options,
    );
    expect(Object.keys(connected.tools)).toContain("getCalendarEvents");
    expect(connected.prompt).toContain("Wed Dec 16, 10:00 AM to 10:30 AM");
    expect(Object.keys(notConnected.tools)).not.toContain("getCalendarEvents");
    expect(notConnected.prompt).toContain("No calendar connected.");
  });

  it("shows the time in the user's timezone and marks sources that failed to load", async () => {
    mockGenerateText.mockResolvedValue({ steps: [] });

    await runRoutine(createContext({ inbox: null, needsReply: null }));

    const [options] = mockGenerateText.mock.calls[0];
    expect(options.prompt).toContain(
      "Current time: Wed Dec 16, 8:00 AM (America/Los_Angeles)",
    );
    expect(options.prompt).toContain("<inbox>\nUnavailable.\n</inbox>");
    expect(options.prompt).toContain(
      "<emails_needing_reply>\nUnavailable.\n</emails_needing_reply>",
    );
  });

  it("links only emails the run saw", async () => {
    mockGenerateText.mockImplementation(async (options) => {
      await options.tools.finalizeRoutine.execute({
        headline: "Two replies are due.",
        items: [
          { text: "Reply to Ana about the contract", messageId: "m-context" },
          { text: "Answer Ben's pricing question", messageId: "m-search" },
          { text: "Confirm the venue", messageId: "m-invented" },
          { text: "Book travel" },
        ],
      });

      return {
        steps: [
          {
            toolResults: [
              {
                toolName: "searchInbox",
                output: {
                  messages: [
                    {
                      messageId: "m-search",
                      threadId: "t-search",
                      externalUrl: null,
                      from: "Ben <ben@example.com>",
                      subject: "Pricing",
                      date: "Tue, 15 Dec 2026 09:30:00 -0800",
                    },
                  ],
                },
              },
            ],
          },
        ],
      };
    });

    const result = await runRoutine(
      createContext({ needsReply: [createMessage("m-context", "t-context")] }),
    );

    expect(result).toEqual({
      headline: "Two replies are due.",
      items: [
        {
          text: "Reply to Ana about the contract",
          email: {
            messageId: "m-context",
            threadId: "t-context",
            externalUrl: null,
            from: "sender@example.com",
            subject: "Hello",
            date: "2026-12-15T12:00:00.000Z",
          },
        },
        {
          text: "Answer Ben's pricing question",
          email: {
            messageId: "m-search",
            threadId: "t-search",
            externalUrl: null,
            from: "Ben <ben@example.com>",
            subject: "Pricing",
            date: "2026-12-15T17:30:00.000Z",
          },
        },
        { text: "Confirm the venue", email: null },
        { text: "Book travel", email: null },
      ],
    });
  });

  it("summarizes the context when the agent does not finalize", async () => {
    mockGenerateText.mockResolvedValue({ steps: [] });

    const result = await runRoutine(
      createContext({
        needsReply: [
          createMessage("m-1", "t-1", {
            from: "Ana Ruiz <ana@example.com>",
            subject: "Contract",
          }),
          createMessage("m-2", "t-2", {
            from: "ben@example.com",
            subject: "Pricing",
          }),
        ],
        pendingApprovals: 1,
      }),
    );

    expect(result).toEqual({
      headline: "You have 2 emails to reply to and 1 action to approve.",
      items: [
        {
          text: "Reply to Ana Ruiz: Contract",
          email: expect.objectContaining({ messageId: "m-1", threadId: "t-1" }),
        },
        {
          text: "Reply to ben@example.com: Pricing",
          email: expect.objectContaining({ messageId: "m-2", threadId: "t-2" }),
        },
      ],
    });
  });
});

function runRoutine(context: RoutineContext) {
  return aiRunRoutine({
    routine: { name: "Morning briefing", prompt: "What needs me today?" },
    context,
    emailAccount,
    now,
    logger,
  });
}

function createContext(overrides: Partial<RoutineContext> = {}) {
  return {
    calendar: { connected: false, complete: true, events: [] },
    needsReply: [],
    awaitingReply: [],
    pendingApprovals: 0,
    inbox: { total: 10, unread: 2 },
    recentInbox: [],
    ...overrides,
  } satisfies RoutineContext;
}

function createMessage(
  messageId: string,
  threadId: string,
  overrides: Partial<RoutineMessage> = {},
): RoutineMessage {
  return {
    messageId,
    threadId,
    externalUrl: null,
    from: "sender@example.com",
    to: "user@example.com",
    subject: "Hello",
    snippet: "Hi there",
    date: new Date("2026-12-15T12:00:00Z"),
    ...overrides,
  };
}
