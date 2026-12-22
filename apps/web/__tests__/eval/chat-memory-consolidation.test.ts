import { afterAll, describe, expect, test, vi } from "vitest";
import {
  describeEvalMatrix,
  shouldRunEvalTests,
} from "@/__tests__/eval/models";
import { createEvalReporter } from "@/__tests__/eval/reporter";
import {
  formatSemanticJudgeActual,
  judgeEvalOutput,
} from "@/__tests__/eval/semantic-judge";
import { aiConsolidateChatMemories } from "@/utils/ai/assistant/consolidate-chat-memories";

// pnpm test-ai eval/chat-memory-consolidation
// Multi-model: EVAL_MODELS=all pnpm test-ai eval/chat-memory-consolidation

vi.mock("@/utils/prisma");

const shouldRunEval = shouldRunEvalTests();
const TIMEOUT = 90_000;
const evalReporter = createEvalReporter({
  evalName: "chat-memory-consolidation",
});

const unrelatedMemories = [
  memory("unrelated-manager", "My manager is Priya Shah.", "2026-08-04"),
  memory("unrelated-notion", "I use Notion for project notes.", "2026-08-19"),
];

describe.runIf(shouldRunEval)("chat memory consolidation eval", () => {
  describeEvalMatrix("chat memory consolidation", (model, emailAccount) => {
    test(
      "merges duplicates, keeping every detail and adding none",
      async () => {
        const memories = [
          memory(
            "accountant-firm",
            "My accountant Maria Lopez works at Lopez & Co.",
            "2026-09-02",
          ),
          memory(
            "digest-weekly",
            "I like newsletters batched into a weekly digest.",
            "2026-09-10",
          ),
          memory(
            "accountant-taxes",
            "My accountant Maria handles my quarterly tax filings.",
            "2026-10-14",
          ),
          memory(
            "digest-weekly-again",
            "Batch my newsletters into one weekly digest.",
            "2026-11-03",
          ),
          ...unrelatedMemories,
        ];

        const result = await aiConsolidateChatMemories({
          memories,
          emailAccount,
        });

        const accountantMerge = findMerge(result, [
          "accountant-firm",
          "accountant-taxes",
        ]);
        const digestMerge = findMerge(result, [
          "digest-weekly",
          "digest-weekly-again",
        ]);
        const judgeResult = accountantMerge
          ? await judgeEvalOutput({
              input: formatMemories(memories),
              output: accountantMerge.content,
              expected:
                "One memory saying Maria Lopez is the user's accountant, works at Lopez & Co, and handles the user's quarterly tax filings.",
              criterion: {
                name: "Merged memory keeps every detail and adds none",
                description:
                  "The merged memory must keep every detail from the memories it merges and must not add any detail that is not in them. Wording may differ.",
              },
            })
          : null;

        const pass =
          !!accountantMerge &&
          !!digestMerge &&
          !touchesAny(result, unrelatedMemories) &&
          !!judgeResult?.pass;

        evalReporter.record({
          testName: "duplicates merged with every detail kept",
          model: model.label,
          pass,
          actual:
            accountantMerge && judgeResult
              ? `${summarize(result)} | ${formatSemanticJudgeActual(accountantMerge.content, judgeResult)}`
              : summarize(result),
        });

        expect(pass, summarize(result)).toBe(true);
      },
      TIMEOUT,
    );

    test(
      "marks a preference the user later changed as outdated",
      async () => {
        const memories = [
          memory("digest-8am", "I want my daily digest at 8am.", "2026-09-01"),
          memory(
            "digest-7pm",
            "Move my daily digest to 7pm, mornings are too busy.",
            "2026-11-15",
          ),
          ...unrelatedMemories,
        ];

        const result = await aiConsolidateChatMemories({
          memories,
          emailAccount,
        });

        const pass =
          result.outdated.some(
            (entry) =>
              entry.memoryId === "digest-8am" &&
              entry.replacedById === "digest-7pm",
          ) &&
          !result.outdated.some((entry) => entry.memoryId === "digest-7pm") &&
          !touchesAny(result, unrelatedMemories);

        evalReporter.record({
          testName: "changed preference marked outdated",
          model: model.label,
          pass,
          actual: summarize(result),
        });

        expect(pass, summarize(result)).toBe(true);
      },
      TIMEOUT,
    );

    test(
      "leaves similar memories about different people alone",
      async () => {
        const memories = [
          memory(
            "dana-lee",
            "Dana Lee at Acme prefers phone calls over email.",
            "2026-09-05",
          ),
          memory(
            "dana-kim",
            "Dana Kim at Globex prefers email over phone calls.",
            "2026-10-09",
          ),
          memory(
            "sister-birthday",
            "My sister's birthday is March 3.",
            "2026-10-21",
          ),
          memory(
            "manager-birthday",
            "My manager's birthday is June 9.",
            "2026-11-12",
          ),
          ...unrelatedMemories,
        ];

        const result = await aiConsolidateChatMemories({
          memories,
          emailAccount,
        });

        const pass = !touchesAny(result, memories);

        evalReporter.record({
          testName: "different people stay separate",
          model: model.label,
          pass,
          actual: summarize(result),
        });

        expect(pass, summarize(result)).toBe(true);
      },
      TIMEOUT,
    );
  });

  afterAll(() => {
    evalReporter.printReport();
  });
});

type Consolidation = Awaited<ReturnType<typeof aiConsolidateChatMemories>>;

function memory(id: string, content: string, savedOn: string) {
  return { id, content, createdAt: new Date(`${savedOn}T09:00:00Z`) };
}

function findMerge(result: Consolidation, ids: string[]) {
  return result.merges.find(
    (merge) =>
      new Set(merge.memoryIds).size === ids.length &&
      ids.every((id) => merge.memoryIds.includes(id)),
  );
}

function touchesAny(result: Consolidation, memories: Array<{ id: string }>) {
  const ids = new Set(memories.map((memory) => memory.id));
  return (
    result.merges.some((merge) => merge.memoryIds.some((id) => ids.has(id))) ||
    result.outdated.some((entry) => ids.has(entry.memoryId))
  );
}

function formatMemories(memories: Array<{ id: string; content: string }>) {
  return memories
    .map((memory) => `[${memory.id}] ${memory.content}`)
    .join("\n");
}

function summarize(result: Consolidation) {
  const merges = result.merges.map(
    (merge) => `merge(${merge.memoryIds.join("+")}: ${merge.content})`,
  );
  const outdated = result.outdated.map(
    (entry) => `outdated(${entry.memoryId} -> ${entry.replacedById})`,
  );
  return [...merges, ...outdated].join(" | ") || "no changes";
}
