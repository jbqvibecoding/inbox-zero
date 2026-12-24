import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestLogger, getEmailAccount } from "@/__tests__/helpers";
import type {
  EmailRoutineContext,
  RoutineEmail,
} from "@/utils/automation-jobs/context";
import { aiRunEmailRoutine } from "./run-email-routine";

const { mockGenerateText } = vi.hoisted(() => ({
  mockGenerateText: vi.fn(),
}));

vi.mock("@/utils/llms", () => ({
  createGenerateText: vi.fn(() => mockGenerateText),
}));
vi.mock("@/utils/llms/model", () => ({
  getModel: vi.fn(() => ({ provider: "openai", modelName: "test-model" })),
}));
vi.mock("@/utils/ai/assistant/chat-inbox-tools", () => ({
  searchInboxTool: vi.fn(() => ({ description: "searchInbox" })),
  readEmailTool: vi.fn(() => ({ description: "readEmail" })),
}));
vi.mock("@/utils/ai/assistant/chat-calendar-tools", () => ({
  getCalendarEventsTool: vi.fn(() => ({ description: "getCalendarEvents" })),
}));

const newEmailRef = {
  messageId: "new",
  threadId: "new-thread",
  externalUrl: null,
  from: "Dana Lee <dana@acme.com>",
  subject: "Renewal",
  date: "2026-12-16T15:58:00.000Z",
};

describe("aiRunEmailRoutine", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("gives the agent the email and what came before it, and says what's missing", async () => {
    mockGenerateText.mockResolvedValue({ steps: [] });

    await runRoutine({
      thread: [createEmail("earlier", { content: "Our contract ends soon" })],
      senderHistory: null,
    });

    const { prompt } = mockGenerateText.mock.calls[0][0];
    expect(prompt).toContain("Can you hold the old price?");
    expect(prompt).toContain("Our contract ends soon");
    expect(prompt).toContain("messageId: earlier");
    expect(prompt).toContain(
      "<recent_threads_with_sender>\nUnavailable.\n</recent_threads_with_sender>",
    );
  });

  it("names the email that started it, and links items only to other emails", async () => {
    mockGenerateText.mockImplementation(async ({ tools }) => {
      await tools.finalizeRoutine.execute({
        headline: "Dana at Acme wants last year's price.",
        items: [
          { text: "She needs an answer by Friday", messageId: "new" },
          { text: "You promised her a quote", messageId: "history" },
          { text: "Her budget is approved", messageId: "invented" },
        ],
      });
      return { steps: [] };
    });

    const result = await runRoutine({
      senderHistory: [createEmail("history", { subject: "Quote" })],
    });

    expect(result).toEqual({
      triggerEmail: newEmailRef,
      headline: "Dana at Acme wants last year's price.",
      items: [
        { text: "She needs an answer by Friday", email: null },
        {
          text: "You promised her a quote",
          email: expect.objectContaining({
            messageId: "history",
            subject: "Quote",
          }),
        },
        { text: "Her budget is approved", email: null },
      ],
    });
  });

  it("still says who wrote when the agent does not finalize", async () => {
    mockGenerateText.mockResolvedValue({ steps: [] });

    const result = await runRoutine();

    expect(result).toEqual({
      triggerEmail: newEmailRef,
      headline: "Dana Lee wrote: Renewal",
      items: [],
    });
  });
});

function runRoutine(overrides: Partial<EmailRoutineContext> = {}) {
  return aiRunEmailRoutine({
    routine: { name: "Customer recap", prompt: "What do they want?" },
    context: {
      email: createEmail("new", { content: "Can you hold the old price?" }),
      thread: [],
      senderHistory: [],
      calendarConnected: false,
      ...overrides,
    },
    emailAccount: { ...getEmailAccount(), name: "Sam" },
    now: new Date("2026-12-16T16:00:00Z"),
    logger: createTestLogger(),
  });
}

function createEmail(
  messageId: string,
  overrides: Partial<RoutineEmail> = {},
): RoutineEmail {
  return {
    messageId,
    threadId: `${messageId}-thread`,
    externalUrl: null,
    from: "Dana Lee <dana@acme.com>",
    to: "sam@example.com",
    subject: "Renewal",
    date: new Date("2026-12-16T15:58:00Z"),
    content: "Hi Sam",
    attachments: [],
    ...overrides,
  };
}
