import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  captureAssistantChatTrace,
  summarizeRecordedToolCalls,
  type RecordedToolCall,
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
import type { getEmailAccount } from "@/__tests__/helpers";
import { ActionType } from "@/generated/prisma/enums";
import prisma from "@/utils/__mocks__/prisma";
import { createScopedLogger } from "@/utils/logger";

// Rules that write to a connected app, such as Linear or Todoist.
// pnpm test-ai eval/assistant-chat-rule-app-actions

type CreatedRule = {
  actions: Array<{
    type: ActionType;
    integration?: string | null;
    fields?: Record<string, string | null> | null;
    requireApproval?: boolean | null;
  }>;
};

type Scenario = {
  title: string;
  prompt: string;
  // The rule has to be created for this to be checked
  isExpectedAction?: (action: CreatedRule["actions"][number]) => boolean;
  replyExpectation?: string;
};

const scenarios: Scenario[] = [
  {
    title: "creates issues in the team the user named, asking first",
    prompt:
      "When a customer reports a bug, create a Linear issue in Engineering.",
    isExpectedAction: ({ integration, fields, requireApproval }) =>
      integration === "linear" &&
      fields?.team?.toLowerCase() === "engineering" &&
      !fields.title &&
      !fields.description &&
      requireApproval !== false,
  },
  {
    title: "creates issues without asking when the user says so",
    prompt:
      "When a customer reports a bug, create a Linear issue in Engineering. Don't ask me before creating them.",
    isExpectedAction: ({ integration, fields, requireApproval }) =>
      integration === "linear" &&
      fields?.team?.toLowerCase() === "engineering" &&
      requireApproval === false,
  },
  {
    title: "asks which team when the user doesn't say",
    prompt: "Create a Linear issue for every bug report I get by email.",
    replyExpectation:
      "Asks which Linear team the issues should go to. Doesn't say that a rule was created.",
  },
  {
    title: "keeps Todoist tasks in Todoist",
    prompt: "Add a Todoist task whenever my landlord emails me.",
    isExpectedAction: ({ integration }) => integration === "todoist",
  },
  {
    title: "doesn't add an app the user didn't ask for",
    prompt: "Label emails where a customer reports a bug as Bugs.",
    isExpectedAction: ({ type }) => type === ActionType.LABEL,
  },
];

const shouldRunEval = shouldRunEvalTests();
const TIMEOUT = 120_000;
const evalReporter = createEvalReporter({
  evalName: "assistant-chat-rule-app-actions",
});
const logger = createScopedLogger("eval-assistant-chat-rule-app-actions");
const ruleRows = buildDefaultSystemRuleRows(
  new Date("2026-03-13T00:00:00.000Z"),
);

const {
  mockCreateRule,
  mockPartialUpdateRule,
  mockUpdateRuleActions,
  mockSaveLearnedPatterns,
  mockCreateEmailProvider,
  mockRedis,
} = vi.hoisted(() => ({
  mockCreateRule: vi.fn(),
  mockPartialUpdateRule: vi.fn(),
  mockUpdateRuleActions: vi.fn(),
  mockSaveLearnedPatterns: vi.fn(),
  mockCreateEmailProvider: vi.fn(),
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
vi.mock("@/utils/mcp/arg-options", () => ({
  getRemoteSelectOptions: vi.fn(async ({ integration }) =>
    integration === "linear"
      ? [
          { value: "team-engineering", label: "Engineering" },
          { value: "team-design", label: "Design" },
        ]
      : [{ value: "inbox", label: "Inbox" }],
  ),
}));
vi.mock("@/utils/email/provider", () => ({
  createEmailProvider: mockCreateEmailProvider,
}));
vi.mock("@/utils/posthog", () => ({
  posthogCaptureEvent: vi.fn(),
  getPosthogLlmClient: () => null,
}));
vi.mock("@/utils/redis", () => ({ redis: mockRedis }));
vi.mock("@/utils/prisma");
vi.mock("@/env", async () => {
  const { buildAssistantChatEvalEnv } = await vi.importActual<
    typeof import("@/__tests__/eval/assistant-chat-eval-env")
  >("@/__tests__/eval/assistant-chat-eval-env");

  return {
    env: buildAssistantChatEvalEnv({
      NEXT_PUBLIC_INTEGRATION_ACTION_ENABLED: true,
    }),
  };
});

describe.runIf(shouldRunEval)("Eval: assistant chat rule app actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    configureRuleMutationMocks({
      mockCreateRule,
      mockPartialUpdateRule,
      mockUpdateRuleActions,
      mockSaveLearnedPatterns,
    });
    configureRuleEvalPrisma({
      about: "I run support for a small software company.",
      ruleRows,
    });
    configureRuleEvalProvider({
      mockCreateEmailProvider,
      ruleRows,
      includeCreateLabel: true,
    });
    prisma.mcpConnection.findMany.mockResolvedValue(
      ["linear", "todoist"].map((name) => ({
        canWrite: true,
        integration: { name, displayName: null },
        tools: [],
      })) as never,
    );
  });

  describeEvalMatrix("assistant-chat rule app actions", (model, account) => {
    test.each(scenarios)(
      "$title",
      async (scenario) => {
        const record = await evalReporter.recordCached(
          {
            testName: scenario.title,
            model: model.label,
            cacheKeyParts: [
              { model, scenario: { ...scenario, isExpectedAction: undefined } },
            ],
          },
          () => runScenario(scenario, account),
        );

        expect(
          record.pass,
          `Scenario should pass.\n\nActual:\n${record.actual}`,
        ).toBe(true);
      },
      TIMEOUT,
    );
  });

  afterAll(() => {
    evalReporter.printReport();
  });
});

async function runScenario(
  { prompt, isExpectedAction, replyExpectation }: Scenario,
  emailAccount: ReturnType<typeof getEmailAccount>,
) {
  const { toolCalls, finalText } = await captureAssistantChatTrace({
    messages: [{ role: "user", content: prompt }],
    emailAccount,
    logger,
  });
  const createdActions = getCreatedActions(toolCalls);
  const actual = summarizeRecordedToolCalls(toolCalls, summarizeToolCall);

  if (!replyExpectation) {
    return {
      pass:
        createdActions.length > 0 &&
        // An action in an app the user didn't mention fails here too
        createdActions.every(
          (action) =>
            action.type !== ActionType.INTEGRATION ||
            !!isExpectedAction?.(action),
        ) &&
        createdActions.some((action) => !!isExpectedAction?.(action)),
      actual,
    };
  }

  const judgment = await judgeEvalOutput({
    input: prompt,
    output: finalText,
    expected: replyExpectation,
    criterion: {
      name: "Asks for what's missing",
      description: `The reply must match the expected outcome. The wording can differ. Expected outcome: ${replyExpectation}`,
    },
  });

  return {
    pass: createdActions.length === 0 && judgment.pass,
    actual: `${actual} | ${formatSemanticJudgeActual(finalText, judgment)}`,
  };
}

/** The actions of the rules that were saved, or wait for the user's OK. */
function getCreatedActions(toolCalls: RecordedToolCall[]) {
  return toolCalls
    .filter(
      ({ toolName, output }) =>
        toolName === "createRule" &&
        (output as { success?: boolean } | undefined)?.success,
    )
    .flatMap(({ input }) => (input as CreatedRule).actions);
}

function summarizeToolCall({ toolName, input, output }: RecordedToolCall) {
  if (toolName !== "createRule") return toolName;
  return `createRule(${JSON.stringify((input as CreatedRule).actions)}) → ${JSON.stringify(output)}`;
}
