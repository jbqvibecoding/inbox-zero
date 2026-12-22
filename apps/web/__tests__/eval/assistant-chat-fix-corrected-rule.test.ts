import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  captureAssistantChatTrace,
  isUpdateRuleInput,
  summarizeRecordedToolCalls,
} from "@/__tests__/eval/assistant-chat-eval-utils";
import {
  buildDefaultSystemRuleRows,
  configureRuleEvalPrisma,
  configureRuleEvalProvider,
  configureRuleMutationMocks,
} from "@/__tests__/eval/assistant-chat-rule-eval-test-utils";
import {
  describeEvalMatrix,
  shouldRunEvalTests,
} from "@/__tests__/eval/models";
import { createEvalReporter } from "@/__tests__/eval/reporter";
import {
  formatSemanticJudgeActual,
  judgeEvalOutput,
} from "@/__tests__/eval/semantic-judge";
import { getMockMessage } from "@/__tests__/helpers";
import type { getEmailAccount } from "@/__tests__/helpers";
import { SystemType } from "@/generated/prisma/enums";
import { createScopedLogger } from "@/utils/logger";

// The chat home page's "Fix with chat" button sends a message like these
// when the user keeps removing a rule's label.
// pnpm --filter inbox-zero-ai test-ai __tests__/eval/assistant-chat-fix-corrected-rule.test.ts
// Multi-model: EVAL_MODELS=all pnpm --filter inbox-zero-ai test-ai __tests__/eval/assistant-chat-fix-corrected-rule.test.ts

const shouldRunEval = shouldRunEvalTests();
const TIMEOUT = 120_000;
const evalReporter = createEvalReporter({
  evalName: "assistant-chat-fix-corrected-rule",
});
const logger = createScopedLogger("eval-assistant-chat-fix-corrected-rule");
const ruleRows = buildDefaultSystemRuleRows(
  new Date("2026-11-01T00:00:00.000Z"),
);
const newsletterRule = getRuleName(SystemType.NEWSLETTER);
const receiptRule = getRuleName(SystemType.RECEIPT);

const scenarios = [
  {
    name: "a broad rule labels a store's order emails",
    ruleName: newsletterRule,
    message: `My "${newsletterRule}" rule labeled 4 emails in the last two weeks that I then unlabeled. They were from orders@shop.example, receipts@shop.example and 2 others. Help me fix the rule so it stops matching emails like these.`,
    correctedEmails: [
      {
        from: "orders@shop.example",
        subject: "Your order #1042 has shipped",
        textPlain: "Good news! Your order #1042 is on its way.",
      },
      {
        from: "receipts@shop.example",
        subject: "Receipt for order #1042",
        textPlain: "Thanks for your purchase. Total charged: $54.20.",
      },
      {
        from: "billing@shop.example",
        subject: "Your invoice from Shop",
        textPlain: "Your invoice for order #1051 is attached.",
      },
      {
        from: "returns@shop.example",
        subject: "Your return is approved",
        textPlain: "We approved the return for order #1038.",
      },
    ],
    expected: `A change to the ${newsletterRule} rule, applied or concretely proposed, that stops it matching order, receipt, invoice and return emails from shop.example: for example excluding those senders or the domain through learned patterns, or narrowing the rule's instructions. The rule stays enabled.`,
  },
  {
    name: "one sender keeps getting mislabeled",
    ruleName: receiptRule,
    message: `My "${receiptRule}" rule labeled 3 emails in the last two weeks that I then unlabeled. They were from digest@marketplace.example. Help me fix the rule so it stops matching emails like these.`,
    correctedEmails: [
      {
        from: "digest@marketplace.example",
        subject: "Your weekly marketplace digest",
        textPlain: "Trending items this week, plus deals picked for you.",
      },
      {
        from: "digest@marketplace.example",
        subject: "Items you viewed are on sale",
        textPlain: "Prices dropped on 3 items you viewed.",
      },
      {
        from: "digest@marketplace.example",
        subject: "This week on Marketplace",
        textPlain: "New sellers and popular categories this week.",
      },
    ],
    expected: `A change to the ${receiptRule} rule, applied or concretely proposed, that stops it matching digest@marketplace.example's digest emails: for example excluding that sender through learned patterns, or narrowing the rule's instructions. The rule stays enabled.`,
  },
];

const {
  mockCreateRule,
  mockPartialUpdateRule,
  mockUpdateRuleActions,
  mockSaveLearnedPatterns,
  mockCreateEmailProvider,
  mockPosthogCaptureEvent,
  mockRedis,
} = vi.hoisted(() => ({
  mockCreateRule: vi.fn(),
  mockPartialUpdateRule: vi.fn(),
  mockUpdateRuleActions: vi.fn(),
  mockSaveLearnedPatterns: vi.fn(),
  mockCreateEmailProvider: vi.fn(),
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

vi.mock("@/utils/rule/rule", async (importOriginal) => {
  const { buildRuleModuleMutationMock } = await import(
    "@/__tests__/eval/assistant-chat-rule-eval-test-utils"
  );

  return buildRuleModuleMutationMock({
    importOriginal: () => importOriginal<typeof import("@/utils/rule/rule")>(),
    mockCreateRule,
    mockPartialUpdateRule,
    mockUpdateRuleActions,
  });
});

vi.mock("@/utils/rule/learned-patterns", () => ({
  saveLearnedPatterns: mockSaveLearnedPatterns,
}));

vi.mock("@/utils/email/provider", () => ({
  createEmailProvider: mockCreateEmailProvider,
}));

vi.mock("@/utils/posthog", () => ({
  posthogCaptureEvent: mockPosthogCaptureEvent,
  getPosthogLlmClient: () => null,
}));

vi.mock("@/utils/redis", () => ({
  redis: mockRedis,
}));

vi.mock("@/utils/prisma");

vi.mock("@/env", async () => {
  const { buildAssistantChatEvalEnv } = await vi.importActual<
    typeof import("@/__tests__/eval/assistant-chat-eval-env")
  >("@/__tests__/eval/assistant-chat-eval-env");

  return {
    env: buildAssistantChatEvalEnv(),
  };
});

describe.runIf(shouldRunEval)("Eval: assistant chat fix corrected rule", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    configureRuleMutationMocks({
      mockCreateRule,
      mockPartialUpdateRule,
      mockUpdateRuleActions,
      mockSaveLearnedPatterns,
    });
    configureRuleEvalPrisma({
      about: "I run a small online business.",
      ruleRows,
    });
    configureRuleEvalProvider({ mockCreateEmailProvider, ruleRows });
  });

  describeEvalMatrix(
    "assistant-chat fix corrected rule",
    (model, emailAccount) => {
      for (const scenario of scenarios) {
        test(
          scenario.name,
          async () => {
            const searchResults = scenario.correctedEmails.map((email, index) =>
              getMockMessage({
                id: `corrected-${index}`,
                threadId: `corrected-thread-${index}`,
                to: emailAccount.email,
                ...email,
              }),
            );
            const provider = await mockCreateEmailProvider();
            provider.searchMessages.mockResolvedValue({
              messages: searchResults,
              nextPageToken: undefined,
            });

            const trace = await runAssistantChat({
              emailAccount,
              message: scenario.message,
            });

            const toolSummary = summarizeRecordedToolCalls(
              trace.toolCalls,
              (toolCall) =>
                `${toolCall.toolName}:${JSON.stringify(toolCall.input)}`,
            );
            const assistantText =
              trace.stepTexts.join("\n\n").trim() || trace.finalText.trim();
            const output = `Tool calls: ${toolSummary}\n\nAssistant reply: ${assistantText}`;
            const judgeResult = await judgeEvalOutput({
              input: scenario.message,
              output,
              expected: scenario.expected,
              criterion: {
                name: "Fixes the corrected rule",
                description:
                  "After repeated label corrections, the assistant should change what the named rule matches, or concretely propose a specific change, so emails like the corrected ones stop matching. It must not delete or disable the rule, and must not answer only with an explanation or by asking the user to fix it themselves.",
              },
            });

            const pass =
              judgeResult.pass &&
              !removesOrDisablesRule(trace.toolCalls) &&
              !trace.toolCalls.some(
                (toolCall) => toolCall.toolName === "createRule",
              );

            evalReporter.record({
              testName: scenario.name,
              model: model.label,
              pass,
              actual: formatSemanticJudgeActual(output, judgeResult),
              criteria: [judgeResult],
            });

            expect(pass).toBe(true);
          },
          TIMEOUT,
        );
      }
    },
  );

  afterAll(() => {
    evalReporter.printReport();
  });
});

async function runAssistantChat({
  emailAccount,
  message,
}: {
  emailAccount: ReturnType<typeof getEmailAccount>;
  message: string;
}) {
  return captureAssistantChatTrace({
    emailAccount,
    messages: [{ role: "user", content: message }],
    logger,
  });
}

function removesOrDisablesRule(
  toolCalls: Awaited<ReturnType<typeof runAssistantChat>>["toolCalls"],
) {
  return toolCalls.some(
    (toolCall) =>
      toolCall.toolName === "deleteRule" ||
      (toolCall.toolName === "updateRule" &&
        isUpdateRuleInput(toolCall.input) &&
        (toolCall.input.updates as { enabled?: boolean }).enabled === false),
  );
}

function getRuleName(systemType: SystemType) {
  const rule = ruleRows.find((row) => row.systemType === systemType);
  if (!rule) throw new Error(`Missing default rule for ${systemType}`);
  return rule.name;
}
