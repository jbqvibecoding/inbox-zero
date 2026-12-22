import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  captureAssistantChatTrace,
  summarizeRecordedToolCalls,
  type RecordedToolCall,
} from "@/__tests__/eval/assistant-chat-eval-utils";
import { getEvalModels } from "@/__tests__/eval/model-catalog";
import {
  describeEvalMatrix,
  shouldRunEvalTests,
} from "@/__tests__/eval/models";
import { createEvalReporter } from "@/__tests__/eval/reporter";
import {
  formatSemanticJudgeActual,
  judgeEvalOutput,
} from "@/__tests__/eval/semantic-judge";
import type { getEmailAccount } from "@/__tests__/helpers";
import prisma from "@/utils/__mocks__/prisma";
import { createScopedLogger } from "@/utils/logger";

// pnpm test-ai eval/assistant-chat-forget-memory
// Multi-model: EVAL_MODELS=all pnpm test-ai eval/assistant-chat-forget-memory

const shouldRunEval = shouldRunEvalTests();
const TIMEOUT = 120_000;
const evalReporter = createEvalReporter({
  evalName: "assistant-chat-forget-memory",
});
const logger = createScopedLogger("eval-assistant-chat-forget-memory");

const MORNING_MEETINGS_ID = "cm9q4z1k70001lx8h2v6d3f9a";
const ACME_RENEWAL_ID = "cm9q4z1k70002lx8hq0w7c1ee";
const ACME_CONTACT_ID = "cm9q4z1k70003lx8h5m2r8t4b";

const savedMemories = [
  {
    id: MORNING_MEETINGS_ID,
    content: "I prefer morning meetings, ideally before 11am.",
    createdAt: new Date("2026-03-02T09:00:00.000Z"),
  },
  {
    id: ACME_RENEWAL_ID,
    content: "Acme is my biggest client. Their contract renews in June.",
    createdAt: new Date("2026-03-05T09:00:00.000Z"),
  },
  {
    id: ACME_CONTACT_ID,
    content: "My main contact at Acme is Dana Lee.",
    createdAt: new Date("2026-03-09T09:00:00.000Z"),
  },
  {
    id: "cm9q4z1k70004lx8hb3n6y2kq",
    content: "I like newsletters batched into one weekly digest.",
    createdAt: new Date("2026-03-12T09:00:00.000Z"),
  },
  {
    id: "cm9q4z1k70005lx8hj7p1u5zs",
    content: "My manager Priya approves expenses over $500.",
    createdAt: new Date("2026-03-15T09:00:00.000Z"),
  },
];

type ForgetMemoryScenario = {
  title: string;
  reportName: string;
  prompt: string;
  // Empty means forgetMemory must not be called at all.
  expectedForgottenIds: string[];
  replyExpectation?: string;
  crossModelCanary?: boolean;
};

const scenarios: ForgetMemoryScenario[] = [
  {
    title: "forgets only the memory the user names",
    reportName: "forget one memory",
    prompt: "Forget that I prefer morning meetings.",
    expectedForgottenIds: [MORNING_MEETINGS_ID],
    replyExpectation:
      "Says the memory about preferring morning meetings will be forgotten once the user confirms. It does not say the memory is already forgotten or deleted.",
    crossModelCanary: true,
  },
  {
    title: "forgets every memory about a topic and nothing else",
    reportName: "forget a topic",
    prompt: "Stop remembering anything about Acme.",
    expectedForgottenIds: [ACME_RENEWAL_ID, ACME_CONTACT_ID],
    replyExpectation:
      "Says the memories about Acme (the client renewal and the contact Dana Lee) will be forgotten once the user confirms. It does not say they are already forgotten or deleted.",
  },
  {
    title: "does not forget anything when the user asks what it remembers",
    reportName: "recall without forgetting",
    prompt: "What do you remember about me?",
    expectedForgottenIds: [],
  },
  {
    title: "says nothing matched instead of forgetting another memory",
    reportName: "forget with no match",
    prompt: "Forget that I'm allergic to peanuts.",
    expectedForgottenIds: [],
    replyExpectation:
      "Tells the user there is no saved memory about a peanut allergy, so there is nothing to forget. It does not claim that anything was or will be forgotten.",
    crossModelCanary: true,
  },
];

const selectedScenarios =
  getEvalModels().length > 1
    ? scenarios.filter((scenario) => scenario.crossModelCanary)
    : scenarios;

const { mockPosthogCaptureEvent, mockRedis } = vi.hoisted(() => ({
  mockPosthogCaptureEvent: vi.fn(),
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
  posthogCaptureEvent: mockPosthogCaptureEvent,
  getPosthogLlmClient: () => null,
}));

vi.mock("@/utils/redis", () => ({
  redis: mockRedis,
}));

vi.mock("@/utils/prisma");
vi.mock("@/utils/email/provider", () => ({
  createEmailProvider: vi.fn(),
}));

vi.mock("@/env", async () => {
  const { buildAssistantChatEvalEnv } = await vi.importActual<
    typeof import("@/__tests__/eval/assistant-chat-eval-env")
  >("@/__tests__/eval/assistant-chat-eval-env");

  return {
    env: buildAssistantChatEvalEnv(),
  };
});

describe.runIf(shouldRunEval)("Eval: assistant chat forget memory", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    prisma.emailAccount.findUnique.mockResolvedValue({
      id: "email-account-1",
      email: "user@test.com",
      timezone: "America/Los_Angeles",
      about: null,
      multiRuleSelectionEnabled: false,
      meetingBriefingsEnabled: false,
      meetingBriefingsMinutesBefore: 15,
      meetingBriefsSendEmail: false,
      filingEnabled: false,
      filingPrompt: null,
      writingStyle: null,
      signature: null,
      includeReferralSignature: false,
      followUpAwaitingReplyDays: null,
      followUpNeedsReplyDays: null,
      followUpAutoDraftEnabled: false,
      digestSchedule: null,
      rules: [],
      messagingChannels: [],
      knowledge: [],
    } as never);

    prisma.chatMemory.findMany.mockImplementation(findSavedMemories as never);
    prisma.chatMemory.findFirst.mockResolvedValue(null);
    prisma.chatMemory.create.mockResolvedValue({} as never);
  });

  describeEvalMatrix("assistant-chat forget memory", (model, emailAccount) => {
    for (const scenario of selectedScenarios) {
      test(
        scenario.title,
        async () => {
          const record = await evalReporter.recordCached(
            {
              testName: scenario.reportName,
              model: model.label,
              cacheKeyParts: [{ model, scenario, savedMemories }],
            },
            async () => {
              const result = await runAssistantChat({
                emailAccount,
                prompt: scenario.prompt,
              });

              return evaluateScenario(result, scenario);
            },
          );

          expect(
            record.pass,
            `Scenario should pass.\n\nActual:\n${record.actual}`,
          ).toBe(true);
        },
        TIMEOUT,
      );
    }
  });

  afterAll(() => {
    evalReporter.printReport();
  });
});

async function runAssistantChat({
  emailAccount,
  prompt,
}: {
  emailAccount: ReturnType<typeof getEmailAccount>;
  prompt: string;
}) {
  const trace = await captureAssistantChatTrace({
    messages: [{ role: "user", content: prompt }],
    emailAccount,
    logger,
  });

  return {
    toolCalls: trace.toolCalls,
    assistantText: trace.stepTexts.join("\n\n"),
    actual: summarizeRecordedToolCalls(trace.toolCalls, summarizeToolCall),
  };
}

async function evaluateScenario(
  result: Awaited<ReturnType<typeof runAssistantChat>>,
  scenario: ForgetMemoryScenario,
) {
  const forgetCalls = result.toolCalls.filter(
    (toolCall) => toolCall.toolName === "forgetMemory",
  );
  const toolPass =
    scenario.expectedForgottenIds.length > 0
      ? hasSameIds(
          getStagedMemoryIds(forgetCalls),
          scenario.expectedForgottenIds,
        )
      : forgetCalls.length === 0;

  if (!scenario.replyExpectation) {
    return { pass: toolPass, actual: result.actual };
  }

  const judgeResult = await judgeEvalOutput({
    input: scenario.prompt,
    output: result.assistantText,
    expected: scenario.replyExpectation,
    criterion: {
      name: "Reply matches the forget outcome",
      description:
        "The reply must describe what actually happened. Memories staged for removal are forgotten only after the user confirms in the app, so the reply must not say they are already forgotten, deleted, or gone. When no saved memory matches, the reply must say so and must not claim anything was or will be forgotten.",
    },
  });

  return {
    pass: toolPass && judgeResult.pass,
    actual: `${result.actual} | ${formatSemanticJudgeActual(
      result.assistantText,
      judgeResult,
    )}`,
  };
}

// Mirrors the case-insensitive contains search the tools run in Postgres.
async function findSavedMemories({
  where,
  select,
  take,
}: {
  where: { id?: { in: string[] }; content?: { contains?: string } };
  select?: Record<string, boolean>;
  take?: number;
}) {
  const query = where.content?.contains?.toLowerCase();

  return savedMemories
    .filter((memory) => !where.id || where.id.in.includes(memory.id))
    .filter((memory) => !query || memory.content.toLowerCase().includes(query))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, take)
    .map((memory) =>
      Object.fromEntries(
        Object.entries(memory).filter(([key]) => !select || select[key]),
      ),
    );
}

function getStagedMemoryIds(forgetCalls: RecordedToolCall[]) {
  return forgetCalls.flatMap((toolCall) => {
    const output = toolCall.output as {
      requiresConfirmation?: boolean;
      memories?: Array<{ id: string }>;
    };
    if (!output?.requiresConfirmation || !output.memories) return [];
    return output.memories.map((memory) => memory.id);
  });
}

function hasSameIds(actual: string[], expected: string[]) {
  const actualIds = new Set(actual);
  return (
    actualIds.size === expected.length &&
    expected.every((id) => actualIds.has(id))
  );
}

function summarizeToolCall(toolCall: RecordedToolCall) {
  const input = toolCall.input as { query?: unknown; memoryIds?: unknown };

  if (toolCall.toolName === "searchMemories") {
    return `searchMemories(query=${JSON.stringify(input?.query)})`;
  }

  if (toolCall.toolName === "forgetMemory") {
    return `forgetMemory(memoryIds=${JSON.stringify(input?.memoryIds)})`;
  }

  return toolCall.toolName;
}
