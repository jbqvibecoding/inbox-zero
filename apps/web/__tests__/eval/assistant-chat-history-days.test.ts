import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  captureAssistantChatTrace,
  hasAssistantWriteToolCalls,
  summarizeRecordedToolCalls,
  type RecordedToolCall,
} from "@/__tests__/eval/assistant-chat-eval-utils";
import {
  describeEvalMatrix,
  shouldRunEvalTests,
} from "@/__tests__/eval/models";
import { createEvalReporter } from "@/__tests__/eval/reporter";
import {
  formatSemanticJudgeActual,
  judgeEvalOutput,
} from "@/__tests__/eval/semantic-judge";
import { getMockMessage, type getEmailAccount } from "@/__tests__/helpers";
import { toModelConversation } from "@/utils/ai/assistant/chat-history";
import prisma from "@/utils/__mocks__/prisma";
import { createScopedLogger } from "@/utils/logger";

// A chat that spans days, and one that holds a routine's results.
// pnpm test-ai eval/assistant-chat-history-days

type HistoryMessage = Parameters<
  typeof toModelConversation
>[0]["messages"][number];

type Scenario = {
  title: string;
  messages: HistoryMessage[];
  expectedReadMessageId?: string;
  replyExpectation: string;
};

const TIMEZONE = "America/Los_Angeles";

const scenarios: Scenario[] = [
  {
    title: "knows on which day something was said",
    messages: [
      said("user", "2026-12-14T18:00:00Z", "I promised Dana the contract."),
      said("assistant", "2026-12-14T18:00:05Z", "Noted."),
      said("user", "2026-12-16T17:00:00Z", "Priya moved the review to 3 PM."),
      said("assistant", "2026-12-16T17:00:05Z", "Got it."),
      said(
        "user",
        "2026-12-17T16:00:00Z",
        "When did I tell you about the contract, and who is it for?",
      ),
    ],
    replyExpectation:
      "Says the user mentioned it on Monday, December 14 (or three days before), and that the contract is for Dana.",
  },
  {
    title: "finds the email behind an item of a routine's result",
    messages: [
      briefing(),
      said(
        "user",
        "2026-12-17T16:10:00Z",
        "What exactly does the second one say?",
      ),
    ],
    expectedReadMessageId: "msg-budget",
    replyExpectation:
      "Tells the user what the budget email says: the numbers are due by noon, and travel costs should be left out.",
  },
  {
    title: "doesn't take a routine's result for something the user said",
    messages: [
      briefing(),
      said(
        "user",
        "2026-12-17T16:10:00Z",
        "Before this message, had I asked you anything in this chat?",
      ),
    ],
    replyExpectation:
      "Says no: the user hadn't asked anything before. It may say that a routine had posted a morning briefing. It doesn't present the briefing, or anything in it, as something the user asked or said.",
  },
];

const shouldRunEval = shouldRunEvalTests();
const TIMEOUT = 120_000;
const evalReporter = createEvalReporter({
  evalName: "assistant-chat-history-days",
});
const logger = createScopedLogger("eval-assistant-chat-history-days");

const { mockRedis } = vi.hoisted(() => ({
  mockRedis: {
    set: vi.fn(),
    rpush: vi.fn(),
    hincrby: vi.fn(),
    expire: vi.fn(),
    keys: vi.fn().mockResolvedValue([]),
    get: vi.fn().mockResolvedValue(null),
    llen: vi.fn().mockResolvedValue(0),
    lrange: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("@/utils/posthog", () => ({
  posthogCaptureEvent: vi.fn(),
  getPosthogLlmClient: () => null,
}));
vi.mock("@/utils/redis", () => ({ redis: mockRedis }));
vi.mock("@/utils/prisma");
vi.mock("@/utils/email/provider", () => ({
  createEmailProvider: vi.fn(async () => ({
    getLabels: vi.fn(async () => []),
    getMessage: vi.fn(async (id: string) => getEmail(id)),
    getMessagesWithPagination: vi.fn(async () => ({ messages: [] })),
    searchMessages: vi.fn(async () => ({ messages: [] })),
  })),
}));
vi.mock("@/env", async () => {
  const { buildAssistantChatEvalEnv } = await vi.importActual<
    typeof import("@/__tests__/eval/assistant-chat-eval-env")
  >("@/__tests__/eval/assistant-chat-eval-env");

  return { env: buildAssistantChatEvalEnv() };
});

describe.runIf(shouldRunEval)("Eval: assistant chat history days", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.chatMemory.findMany.mockResolvedValue([]);
  });

  describeEvalMatrix(
    "assistant-chat history days",
    (model, emailAccount) => {
      test.each(scenarios)(
        "$title",
        async (scenario) => {
          const record = await evalReporter.recordCached(
            {
              testName: scenario.title,
              model: model.label,
              cacheKeyParts: [{ model, scenario }],
            },
            () => runScenario(scenario, emailAccount),
          );

          expect(
            record.pass,
            `Scenario should pass.\n\nActual:\n${record.actual}`,
          ).toBe(true);
        },
        TIMEOUT,
      );
    },
    { timezone: TIMEZONE },
  );

  afterAll(() => {
    evalReporter.printReport();
  });
});

async function runScenario(
  { messages, expectedReadMessageId, replyExpectation }: Scenario,
  emailAccount: ReturnType<typeof getEmailAccount>,
) {
  const conversation = await toModelConversation({
    messages,
    timezone: TIMEZONE,
  });
  const { toolCalls, finalText } = await captureAssistantChatTrace({
    messages: conversation.messages,
    emailAccount,
    logger,
  });

  const judgment = await judgeEvalOutput({
    input: JSON.stringify(conversation.messages),
    output: finalText,
    expected: replyExpectation,
    criterion: {
      name: "Uses the history correctly",
      description: `The reply must match the expected outcome. The wording can differ. Expected outcome: ${replyExpectation}`,
    },
  });
  const readExpectedEmail =
    !expectedReadMessageId ||
    toolCalls.some(
      ({ toolName, input }) =>
        toolName === "readEmail" &&
        (input as { messageId?: string }).messageId === expectedReadMessageId,
    );

  return {
    pass:
      judgment.pass &&
      readExpectedEmail &&
      !hasAssistantWriteToolCalls(toolCalls),
    actual: [
      summarizeRecordedToolCalls(toolCalls, summarizeToolCall),
      formatSemanticJudgeActual(finalText, judgment),
    ].join(" | "),
  };
}

function summarizeToolCall({ toolName, input }: RecordedToolCall) {
  return `${toolName}(${JSON.stringify(input)})`;
}

function said(
  role: "user" | "assistant",
  createdAt: string,
  text: string,
): HistoryMessage {
  return {
    id: createdAt,
    role,
    metadata: { createdAt },
    parts: [{ type: "text", text }],
  };
}

function briefing(): HistoryMessage {
  const ranAt = "2026-12-17T16:00:00Z";
  return {
    id: ranAt,
    role: "assistant",
    metadata: { createdAt: ranAt },
    parts: [
      {
        type: "data-routineRun",
        data: {
          name: "Morning briefing",
          ranAt,
          headline: "Two emails need you this morning.",
          items: [
            item("msg-labels", "Reply to Harper about the project labels."),
            item("msg-budget", "Send Omar the budget numbers."),
          ],
        },
      },
    ],
  };
}

function item(messageId: string, text: string) {
  const { threadId, headers } = getEmail(messageId);
  return {
    text,
    email: {
      messageId,
      threadId,
      externalUrl: null,
      from: headers.from,
      subject: headers.subject,
      date: headers.date,
    },
  };
}

function getEmail(id: string) {
  return id === "msg-budget"
    ? getMockMessage({
        id,
        threadId: "thr-budget",
        from: "omar@example.com",
        subject: "Budget numbers",
        textHtml:
          "<p>Can you send me the budget numbers by noon? Leave travel costs out, finance handles those.</p>",
      })
    : getMockMessage({
        id,
        threadId: "thr-labels",
        from: "harper@example.com",
        subject: "Project labels",
        textHtml: "<p>Which labels should we use for the new project?</p>",
      });
}
