import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestLogger, getEmailAccount } from "@/__tests__/helpers";
import type { AssistantResponseSurface } from "@/utils/ai/assistant/chat";
import {
  askIntegrationsTool,
  getConnectedAppsForChat,
} from "@/utils/ai/assistant/chat-integration-tools";
import { runIntegrationAgent } from "@/utils/ai/mcp/integration-agent";
import prisma from "@/utils/__mocks__/prisma";

vi.mock("@/utils/prisma");
vi.mock("@/utils/ai/mcp/integration-agent", () => ({
  runIntegrationAgent: vi.fn(),
}));

const change = {
  integration: "linear",
  app: "Linear",
  tool: "save_issue",
  args: { title: "Fix login", team: "team-1" },
};

describe("getConnectedAppsForChat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTier("PLUS_MONTHLY");
  });

  it("says what each connected app can be used for", async () => {
    mockConnections([
      { name: "attio", hasReadTools: true },
      { name: "notion", hasReadTools: true },
      { name: "linear", hasReadTools: true },
      { name: "todoist" },
      { name: "custom_abc", displayName: "Knowledge base", hasReadTools: true },
    ]);

    await expect(getApps()).resolves.toEqual([
      "Attio",
      "Notion (lookups only)",
      "Linear (lookups only until the user allows changes on the Integrations page)",
      "Todoist",
      "Knowledge base",
    ]);
  });

  it("drops the note about Linear once the user allowed changes", async () => {
    mockConnections([{ name: "linear", canWrite: true, hasReadTools: true }]);

    await expect(getApps()).resolves.toEqual(["Linear"]);
  });

  it("leaves out apps the user switched everything off in", async () => {
    mockConnections([
      { name: "notion" },
      { name: "custom_abc", displayName: "Knowledge base" },
    ]);

    await expect(getApps()).resolves.toEqual([]);
  });

  it("offers no apps below the Plus plan", async () => {
    mockTier("STARTER_MONTHLY");
    mockConnections([{ name: "linear", canWrite: true, hasReadTools: true }]);

    await expect(getApps()).resolves.toEqual([]);
  });
});

describe("askIntegrationsTool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["web", "Tell the user it is ready to confirm on the card."],
    [
      "messaging",
      "Tell the user to confirm it in the Inbox Zero app. Nothing is written until they do.",
    ],
    [
      "email",
      "Tell the user to confirm it in the Inbox Zero app. Nothing is written until they do.",
    ],
  ] as const)("asks the user to confirm a change prepared from %s", async (surface, nextStep) => {
    vi.mocked(runIntegrationAgent).mockResolvedValue({
      summary: "An issue is ready to confirm.",
      change,
      unavailableApps: [],
    });

    await expect(ask(surface)).resolves.toEqual({
      success: true,
      actionType: "change_integration",
      requiresConfirmation: true,
      confirmationState: "pending",
      summary: "An issue is ready to confirm.",
      change,
      nextStep,
    });
  });

  it("answers a lookup and says which apps it left out", async () => {
    vi.mocked(runIntegrationAgent).mockResolvedValue({
      summary: "Acme is in the Negotiation stage.",
      unavailableApps: ["Notion"],
    });

    await expect(ask()).resolves.toEqual({
      success: true,
      summary: "Acme is in the Negotiation stage.",
      unavailableApps: ["Notion"],
    });
  });

  it("reports an error when no app could be reached or the agent failed", async () => {
    vi.mocked(runIntegrationAgent).mockResolvedValue({
      summary: "",
      unavailableApps: ["Linear", "Notion"],
    });
    await expect(ask()).resolves.toEqual({
      error: "Couldn't reach Linear, Notion. Try again later.",
    });

    vi.mocked(runIntegrationAgent).mockRejectedValue(new Error("Timed out"));
    await expect(ask()).resolves.toEqual({
      error: expect.stringContaining("Couldn't get an answer"),
    });
  });
});

function getApps() {
  return getConnectedAppsForChat({
    emailAccountId: "email-account-1",
    userId: "user-1",
    logger: createTestLogger(),
  });
}

function ask(responseSurface: AssistantResponseSurface = "web") {
  const { execute } = askIntegrationsTool({
    emailAccount: getEmailAccount(),
    connectedApps: ["Linear"],
    responseSurface,
    logger: createTestLogger(),
  });
  return execute?.(
    { request: "Create an issue for the login bug" },
    {} as never,
  );
}

function mockTier(tier: string) {
  prisma.user.findUnique.mockResolvedValue({
    premium: { tier, stripeSubscriptionStatus: "active" },
  } as never);
}

function mockConnections(
  connections: {
    name: string;
    displayName?: string;
    canWrite?: boolean;
    hasReadTools?: boolean;
  }[],
) {
  prisma.mcpConnection.findMany.mockResolvedValue(
    connections.map(
      ({ name, displayName = null, canWrite = false, hasReadTools }) => ({
        canWrite,
        integration: { name, displayName },
        tools: hasReadTools ? [{ id: "tool-1" }] : [],
      }),
    ) as never,
  );
}
