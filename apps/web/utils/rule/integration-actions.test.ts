import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestLogger } from "@/__tests__/helpers";
import { ActionType } from "@/generated/prisma/enums";
import prisma from "@/utils/__mocks__/prisma";
import { callMcpTool } from "@/utils/mcp/call-tool";
import { resolveIntegrationActions } from "@/utils/rule/integration-actions";

vi.mock("@/utils/prisma");
vi.mock("@/utils/mcp/call-tool", () => ({ callMcpTool: vi.fn() }));
vi.mock("@/utils/integration-action.server", () => ({
  isIntegrationActionEnabledForEmailAccountId: vi.fn().mockResolvedValue(true),
}));

const logger = createTestLogger();

describe("resolveIntegrationActions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockConnections([
      { name: "todoist", canWrite: false },
      { name: "linear", canWrite: true },
    ]);
    vi.mocked(callMcpTool).mockResolvedValue(
      teamList([
        { id: "team-1", name: "Engineering" },
        { id: "team-2", name: "Design" },
      ]),
    );
  });

  it("saves the id of the Linear team the AI named", async () => {
    const [action] = await resolve([linearAction({ team: "engineering" })]);

    expect(action).toMatchObject({
      integrationName: "linear",
      integrationToolName: "save_issue",
      integrationArgs: { team: "team-1", teamName: "Engineering" },
    });
    expect(callMcpTool).toHaveBeenCalledExactlyOnceWith({
      emailAccountId: "account-1",
      integration: "linear",
      toolName: "list_teams",
      args: {},
    });
  });

  it("lists the teams when there's none with that name", async () => {
    await expect(resolve([linearAction({ team: "Support" })])).rejects.toThrow(
      'There\'s no Linear team called "Support". Teams: Engineering, Design.',
    );
  });

  it("says so when the teams can't be loaded", async () => {
    vi.mocked(callMcpTool).mockRejectedValue(new Error("Linear is down"));

    await expect(
      resolve([linearAction({ team: "Engineering" })]),
    ).rejects.toThrow("Couldn't load the team list from Linear. Try again.");
  });

  it("refuses an app that may only be read from", async () => {
    mockConnections([{ name: "linear", canWrite: false }]);

    await expect(
      resolve([linearAction({ team: "Engineering" })]),
    ).rejects.toThrow(
      "Linear doesn't allow changes yet. Allow them on the Integrations page.",
    );
    expect(callMcpTool).not.toHaveBeenCalled();
  });

  it("refuses an app that isn't connected", async () => {
    mockConnections([]);

    await expect(
      resolve([linearAction({ team: "Engineering" })]),
    ).rejects.toThrow("Linear isn't connected.");
  });

  it("carries over each app's own settings when the AI rewrites a rule", async () => {
    const actions = await resolve(
      [
        linearAction({ team: "Engineering", title: "New title" }),
        todoistAction({ content: "New task" }),
      ],
      [
        {
          integrationName: "todoist",
          integrationArgs: { projectId: "project-1", projectName: "Work" },
        },
        {
          integrationName: "linear",
          integrationArgs: { team: "team-1", teamName: "Engineering" },
        },
      ],
    );

    expect(actions.map((action) => action.integrationArgs)).toEqual([
      { team: "team-1", teamName: "Engineering", title: "New title" },
      expect.objectContaining({
        content: "New task",
        projectId: "project-1",
        projectName: "Work",
      }),
    ]);
    // The team is already known, so there's nothing to look up
    expect(callMcpTool).not.toHaveBeenCalled();
  });

  it("leaves an action from the rule editor as it is", async () => {
    const action = {
      type: ActionType.INTEGRATION,
      integrationName: "linear",
      integrationToolName: "save_issue",
      integrationArgs: { team: "team-9", teamName: "Archived team" },
    };

    expect(await resolve([action])).toEqual([action]);
    expect(callMcpTool).not.toHaveBeenCalled();
  });
});

type ResolveInput = Parameters<typeof resolveIntegrationActions>[0];

function resolve(
  actions: ResolveInput["actions"],
  currentActions?: ResolveInput["currentActions"],
) {
  return resolveIntegrationActions({
    actions,
    currentActions,
    emailAccountId: "account-1",
    logger,
  });
}

function linearAction(fields: Record<string, string>) {
  return { type: ActionType.INTEGRATION, integration: "linear", fields };
}

function todoistAction(fields: Record<string, string>) {
  return { type: ActionType.INTEGRATION, integration: "todoist", fields };
}

function mockConnections(apps: { name: string; canWrite: boolean }[]) {
  prisma.mcpConnection.findMany.mockResolvedValue(
    apps.map(({ name, canWrite }) => ({
      canWrite,
      integration: { name },
    })) as never,
  );
}

function teamList(teams: { id: string; name: string }[]) {
  return [{ type: "text", text: JSON.stringify({ teams }) }];
}
