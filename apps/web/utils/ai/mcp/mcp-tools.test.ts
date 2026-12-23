import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";
import { createMcpToolsForAgent } from "./mcp-tools";

const { mockCreateMCPClient, mockGetAuthToken, mockCreateMcpTransport } =
  vi.hoisted(() => ({
    mockCreateMCPClient: vi.fn(),
    mockGetAuthToken: vi.fn(),
    mockCreateMcpTransport: vi.fn(),
  }));

vi.mock("@/utils/prisma");

vi.mock("@ai-sdk/mcp", () => ({
  createMCPClient: mockCreateMCPClient,
}));

vi.mock("@/utils/mcp/oauth", () => ({
  getAuthToken: mockGetAuthToken,
}));

vi.mock("@/utils/mcp/transport", () => ({
  createMcpTransport: mockCreateMcpTransport,
}));

type ConnectionRow = {
  id: string;
  canWrite?: boolean;
  integration: { id: string; name: string };
  tools: { name: string }[];
};

function mockConnections(connections: ConnectionRow[]) {
  prisma.mcpConnection.findMany.mockResolvedValue(
    connections as unknown as Awaited<
      ReturnType<typeof prisma.mcpConnection.findMany>
    >,
  );
}

describe("createMcpToolsForAgent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAuthToken.mockResolvedValue("auth-token");
    mockCreateMcpTransport.mockReturnValue({});
    mockCreateMCPClient.mockResolvedValue({
      tools: vi.fn().mockResolvedValue({
        "notion-search": { description: "search" },
      }),
      close: vi.fn(),
    });
  });

  it("connects to the integration MCP server URL", async () => {
    mockConnections([
      {
        id: "connection-1",
        integration: { id: "integration-1", name: "notion" },
        tools: [{ name: "notion-search" }],
      },
    ]);

    const result = await createMcpToolsForAgent("email-account-1");

    // The MCP endpoint keeps its /mcp suffix (unlike the OAuth discovery URL)
    expect(mockCreateMcpTransport).toHaveBeenCalledWith({
      url: "https://mcp.notion.com/mcp",
      headers: { Authorization: "Bearer auth-token" },
      fetch: undefined,
    });
    expect(Object.keys(result.tools)).toEqual(["notion-search"]);
  });

  it("skips connections for unknown integrations without dropping the rest", async () => {
    mockConnections([
      {
        id: "connection-1",
        integration: { id: "integration-1", name: "removed-integration" },
        tools: [{ name: "some-tool" }],
      },
      {
        id: "connection-2",
        integration: { id: "integration-2", name: "notion" },
        tools: [{ name: "notion-search" }],
      },
    ]);

    const result = await createMcpToolsForAgent("email-account-1");

    expect(mockCreateMcpTransport).toHaveBeenCalledTimes(1);
    expect(Object.keys(result.tools)).toEqual(["notion-search"]);
  });

  it("only queries read tools and never exposes server write tools to the agent", async () => {
    // The DB rows only contain read tools (query excludes isWrite), so a write
    // tool advertised by the MCP server must be dropped by the name filter.
    mockConnections([
      {
        id: "connection-1",
        integration: { id: "integration-1", name: "notion" },
        tools: [{ name: "notion-search" }],
      },
    ]);
    mockCreateMCPClient.mockResolvedValue({
      tools: vi.fn().mockResolvedValue({
        "notion-search": { description: "search" },
        "notion-create-pages": { description: "write tool" },
      }),
      close: vi.fn(),
    });

    const result = await createMcpToolsForAgent("email-account-1");

    expect(prisma.mcpConnection.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tools: { some: { isEnabled: true, isWrite: false } },
        }),
        select: expect.objectContaining({
          tools: expect.objectContaining({
            where: { isEnabled: true, isWrite: false },
          }),
        }),
      }),
    );
    expect(Object.keys(result.tools)).toEqual(["notion-search"]);
  });

  it("continues with other integrations when one client fails", async () => {
    mockConnections([
      {
        id: "connection-1",
        integration: { id: "integration-1", name: "pipedream" },
        tools: [{ name: "app-list-items" }],
      },
      {
        id: "connection-2",
        integration: { id: "integration-2", name: "notion" },
        tools: [{ name: "notion-search" }],
      },
    ]);
    mockCreateMCPClient
      .mockRejectedValueOnce(new Error("connection refused"))
      .mockResolvedValueOnce({
        tools: vi.fn().mockResolvedValue({
          "notion-search": { description: "search" },
        }),
        close: vi.fn(),
      });

    const result = await createMcpToolsForAgent("email-account-1");

    expect(mockCreateMCPClient).toHaveBeenCalledTimes(2);
    expect(Object.keys(result.tools)).toEqual(["notion-search"]);
  });

  it("keeps conflicting custom server tools within provider name limits", async () => {
    const firstServer = `custom_${"a".repeat(32)}`;
    const secondServer = `custom_${"b".repeat(32)}`;
    const toolName = "search_knowledge_base_articles";
    mockConnections([
      {
        id: "connection-1",
        integration: { id: "integration-1", name: firstServer },
        tools: [{ name: toolName }],
      },
      {
        id: "connection-2",
        integration: { id: "integration-2", name: secondServer },
        tools: [{ name: toolName }],
      },
    ]);
    prisma.mcpIntegration.findFirst.mockImplementation(((args: {
      where: { name: string };
    }) =>
      Promise.resolve({
        name: args.where.name,
        displayName: "Knowledge base",
        serverUrl: "https://mcp.example.com/mcp",
        authType: "API_TOKEN",
      })) as never);
    mockCreateMCPClient.mockResolvedValue({
      tools: vi
        .fn()
        .mockResolvedValue({ [toolName]: { description: "search" } }),
      close: vi.fn(),
    });

    const result = await createMcpToolsForAgent("email-account-1");

    expect(Object.keys(result.tools).sort()).toEqual([
      `custom_aaaaaaaa-${toolName}`,
      `custom_bbbbbbbb-${toolName}`,
    ]);
  });

  it("drops tools whose names model providers reject", async () => {
    mockConnections([
      {
        id: "connection-1",
        integration: { id: "integration-1", name: "notion" },
        tools: [{ name: "notion-search" }, { name: "notion.fetch" }],
      },
    ]);
    mockCreateMCPClient.mockResolvedValue({
      tools: vi.fn().mockResolvedValue({
        "notion-search": { description: "search" },
        "notion.fetch": { description: "fetch" },
      }),
      close: vi.fn(),
    });

    const result = await createMcpToolsForAgent("email-account-1");

    expect(Object.keys(result.tools)).toEqual(["notion-search"]);
  });

  it("prefixes an integration tool whose name is reserved by another tool", async () => {
    mockConnections([
      {
        id: "connection-1",
        integration: { id: "integration-1", name: "notion" },
        tools: [{ name: "search_docs" }],
      },
    ]);
    mockCreateMCPClient.mockResolvedValue({
      tools: vi.fn().mockResolvedValue({
        search_docs: { description: "search" },
      }),
      close: vi.fn(),
    });

    const result = await createMcpToolsForAgent("email-account-1", {
      reservedToolNames: ["search_docs"],
    });

    expect(Object.keys(result.tools)).toEqual(["notion-search_docs"]);
  });

  it("prepares a change instead of making it", async () => {
    mockConnections([linearConnection({ canWrite: true })]);
    const { execute } = mockServerTools([
      "list_teams",
      "save_issue",
      "delete_comment",
    ]);
    const prepareWrite = vi.fn().mockReturnValue("Prepared");

    const { tools } = await createMcpToolsForAgent("email-account-1", {
      prepareWrite,
    });
    expect(Object.keys(tools)).toEqual(["list_teams", "save_issue"]);

    await expect(
      callTool(tools.save_issue, { title: "Fix login" }),
    ).resolves.toBe("Prepared");
    expect(prepareWrite).toHaveBeenCalledWith({
      integration: "linear",
      app: "Linear",
      tool: "save_issue",
      args: { title: "Fix login" },
    });
    expect(execute).not.toHaveBeenCalled();

    await callTool(tools.list_teams, {});
    expect(execute).toHaveBeenCalledWith("list_teams");
    expect(prepareWrite).toHaveBeenCalledOnce();
  });

  it("offers no change in an app the user only allowed lookups in", async () => {
    mockConnections([linearConnection({ canWrite: false })]);
    mockServerTools(["list_teams", "save_issue"]);

    const { tools } = await createMcpToolsForAgent("email-account-1", {
      prepareWrite: vi.fn(),
    });

    expect(Object.keys(tools)).toEqual(["list_teams"]);
  });

  it("prepares every tool of a custom server that isn't marked read-only", async () => {
    mockConnections([
      {
        id: "connection-1",
        integration: { id: "integration-1", name: "custom_abc" },
        tools: [{ name: "search" }, { name: "create" }, { name: "remove" }],
      },
    ]);
    prisma.mcpIntegration.findFirst.mockResolvedValue({
      name: "custom_abc",
      displayName: "Knowledge base",
      serverUrl: "https://mcp.example.com/mcp",
      authType: "API_TOKEN",
    } as never);
    const { execute } = mockServerTools(["search", "create", "remove"], {
      search: { readOnlyHint: true },
      remove: { readOnlyHint: false },
    });
    const prepareWrite = vi.fn().mockReturnValue("Prepared");

    const { tools } = await createMcpToolsForAgent("email-account-1", {
      prepareWrite,
    });
    for (const tool of Object.values(tools)) await callTool(tool, {});

    expect(execute.mock.calls).toEqual([["search"]]);
    expect(prepareWrite.mock.calls.map(([write]) => write.tool)).toEqual([
      "create",
      "remove",
    ]);
  });

  it("only looks up Todoist tasks for an agent that can prepare changes", async () => {
    mockConnections([
      {
        id: "connection-1",
        integration: { id: "integration-1", name: "todoist" },
        tools: [],
      },
    ]);
    mockServerTools([
      "find-projects",
      "find-tasks",
      "add-tasks",
      "delete-task",
    ]);

    const readOnly = await createMcpToolsForAgent("email-account-1");
    expect(readOnly.tools).toEqual({});
    expect(mockCreateMCPClient).not.toHaveBeenCalled();

    const { tools } = await createMcpToolsForAgent("email-account-1", {
      prepareWrite: vi.fn(),
    });
    expect(Object.keys(tools)).toEqual([
      "find-projects",
      "find-tasks",
      "add-tasks",
    ]);
  });

  it("names the apps it couldn't reach, without waiting for one that hangs", async () => {
    mockConnections([
      {
        id: "connection-1",
        integration: { id: "integration-1", name: "notion" },
        tools: [{ name: "notion-search" }],
      },
      linearConnection({ canWrite: true }),
    ]);
    const closeHangingClient = vi.fn();
    mockCreateMCPClient
      .mockResolvedValueOnce({
        tools: () => new Promise(() => {}),
        close: closeHangingClient,
      })
      .mockRejectedValueOnce(new Error("connection refused"));

    const result = await createMcpToolsForAgent("email-account-1", {
      abortSignal: AbortSignal.timeout(20),
    });

    expect(result.tools).toEqual({});
    expect(result.unavailableApps.sort()).toEqual(["Linear", "Notion"]);

    await result.cleanup();
    expect(closeHangingClient).toHaveBeenCalledOnce();
  });
});

function linearConnection({ canWrite }: { canWrite: boolean }): ConnectionRow {
  return {
    id: "connection-linear",
    canWrite,
    integration: { id: "integration-linear", name: "linear" },
    tools: [{ name: "list_teams" }],
  };
}

function mockServerTools(
  names: string[],
  annotations: Record<string, { readOnlyHint?: boolean }> = {},
) {
  const execute = vi.fn();
  mockCreateMCPClient.mockResolvedValue({
    tools: async () =>
      Object.fromEntries(
        names.map((name) => [
          name,
          {
            description: name,
            metadata: { annotations: annotations[name] },
            execute: async () => execute(name),
          },
        ]),
      ),
    close: vi.fn(),
  });
  return { execute };
}

function callTool(tool: unknown, args: Record<string, unknown>) {
  return (tool as { execute: (args: unknown) => Promise<unknown> }).execute(
    args,
  );
}
