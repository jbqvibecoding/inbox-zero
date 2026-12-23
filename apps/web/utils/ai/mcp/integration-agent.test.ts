import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestLogger, getEmailAccount } from "@/__tests__/helpers";
import { runIntegrationAgent } from "@/utils/ai/mcp/integration-agent";
import {
  createMcpToolsForAgent,
  type PreparedMcpWrite,
} from "@/utils/ai/mcp/mcp-tools";

const { mockGenerateText } = vi.hoisted(() => ({ mockGenerateText: vi.fn() }));

vi.mock("@/utils/ai/mcp/mcp-tools", () => ({
  createMcpToolsForAgent: vi.fn(),
}));
vi.mock("@/utils/llms", () => ({
  createGenerateText: () => mockGenerateText,
}));
vi.mock("@/utils/llms/use-cases", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/llms/use-cases")>()),
  getModelForUseCase: () => ({ model: "test-model" }),
}));

const cleanup = vi.fn();

describe("runIntegrationAgent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createMcpToolsForAgent).mockResolvedValue({
      tools: { save_issue: {} },
      unavailableApps: [],
      cleanup,
    });
  });

  it("prepares one change and has the model mention the rest", async () => {
    const replies: string[] = [];
    mockGenerateText.mockImplementation(async () => {
      replies.push(prepareIssue("Fix login"), prepareIssue("Fix logout"));
      return { text: " An issue is ready to confirm. " };
    });

    await expect(run()).resolves.toEqual({
      summary: "An issue is ready to confirm.",
      change: issue("Fix login"),
      unavailableApps: [],
    });
    expect(replies).toEqual([
      "Prepared. The user will be asked to confirm it. Nothing was written yet.",
      "Only one change can be prepared per request. Mention the rest in your summary.",
    ]);
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("forgets what a failed attempt prepared when the model call is retried", async () => {
    mockGenerateText.mockImplementation(async ({ prepareStep }) => {
      prepareStep({ stepNumber: 0 });
      prepareIssue("From the failed attempt");
      prepareStep({ stepNumber: 0 });
      prepareIssue("From the retry");
      prepareStep({ stepNumber: 1 });
      return { text: "Ready." };
    });

    await expect(run()).resolves.toMatchObject({
      change: issue("From the retry"),
    });
  });

  it("keeps a prepared change when the model fails after it", async () => {
    mockGenerateText.mockImplementation(async () => {
      prepareIssue("Fix login");
      throw new Error("Timed out");
    });

    await expect(run()).resolves.toEqual({
      summary: "",
      change: issue("Fix login"),
      unavailableApps: [],
    });
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("fails when the model does before preparing anything", async () => {
    mockGenerateText.mockRejectedValue(new Error("Timed out"));

    await expect(run()).rejects.toThrow("Timed out");
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("doesn't ask the model when no app could be reached", async () => {
    vi.mocked(createMcpToolsForAgent).mockResolvedValue({
      tools: {},
      unavailableApps: ["Linear"],
      cleanup,
    });

    await expect(run()).resolves.toEqual({
      summary: "",
      unavailableApps: ["Linear"],
    });
    expect(mockGenerateText).not.toHaveBeenCalled();
  });
});

function run() {
  return runIntegrationAgent({
    request: "Create a Linear issue for the login bug",
    emailAccount: getEmailAccount(),
    abortSignal: new AbortController().signal,
    logger: createTestLogger(),
  });
}

function issue(title: string): PreparedMcpWrite {
  return {
    integration: "linear",
    app: "Linear",
    tool: "save_issue",
    args: { title },
  };
}

function prepareIssue(title: string): string {
  const options = vi.mocked(createMcpToolsForAgent).mock.lastCall?.[1];
  if (!options?.prepareWrite) throw new Error("Changes can't be prepared");
  return options.prepareWrite(issue(title));
}
