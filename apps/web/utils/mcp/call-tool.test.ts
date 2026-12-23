import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { serializeError } from "serialize-error";
import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";

const {
  mockCallTool,
  mockClientClose,
  mockClientConnect,
  mockGetMcpServerConnection,
  mockTransportClose,
} = vi.hoisted(() => ({
  mockCallTool: vi.fn(),
  mockClientClose: vi.fn(),
  mockClientConnect: vi.fn(),
  mockGetMcpServerConnection: vi.fn(),
  mockTransportClose: vi.fn(),
}));

vi.mock("@/utils/prisma");

vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
  Client: class {
    connect = mockClientConnect;
    callTool = mockCallTool;
    close = mockClientClose;
  },
}));

vi.mock("@/utils/mcp/server-connection", () => ({
  getMcpServerConnection: mockGetMcpServerConnection,
}));

vi.mock("@/utils/mcp/transport", () => ({
  createMcpTransport: () => ({ close: mockTransportClose }),
}));

import {
  callMcpTool,
  McpToolOutcomeUnknownError,
  McpToolRejectedError,
} from "@/utils/mcp/call-tool";

describe("callMcpTool", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockGetMcpServerConnection.mockResolvedValue({ url: "https://mcp.test" });
    mockCallTool.mockResolvedValue({ content: [] });
  });

  it("keeps the app's error text out of what gets logged", async () => {
    mockCallTool.mockResolvedValue({
      isError: true,
      content: [
        {
          type: "text",
          text: "Task title copied from a private email",
        },
      ],
    });

    const error = await addTask();

    expect(error).toEqual(new Error("Failed to call todoist tool add-tasks"));
    expect(error).toHaveProperty(
      "reason",
      "Task title copied from a private email",
    );
    expect(JSON.stringify(serializeError(error))).not.toContain("private");
    expect(mockClientClose).toHaveBeenCalledOnce();
    expect(mockTransportClose).toHaveBeenCalledOnce();
  });

  it("fails when Todoist answers but created nothing", async () => {
    const answer = (result: object) =>
      mockCallTool.mockResolvedValue({
        content: [
          { type: "text", text: JSON.stringify(result) },
          { type: "text", text: "Added tasks to projects: 0/1 successful." },
        ],
      });

    answer({ tasks: [], failures: [{ item: "Call Sam", error: "Archived" }] });
    const error = await addTask();
    expect(error).toBeInstanceOf(McpToolRejectedError);
    expect(error).toHaveProperty(
      "reason",
      "Added tasks to projects: 0/1 successful.",
    );

    answer({ tasks: [{ id: "6XR4GqQQCW6Gv9h4" }], failures: [] });
    await expect(addTask()).resolves.not.toBeInstanceOf(Error);
  });

  it.each([
    ["a timeout", new McpError(ErrorCode.RequestTimeout, "Timed out")],
    ["a dropped connection", new McpError(ErrorCode.ConnectionClosed, "Gone")],
    ["a server error", new StreamableHTTPError(502, "Bad gateway")],
    ["a network error", new TypeError("fetch failed")],
  ])("says the change may have happened after %s", async (_name, failure) => {
    mockCallTool.mockRejectedValue(failure);

    await expect(addTask()).resolves.toBeInstanceOf(McpToolOutcomeUnknownError);
  });

  it.each([
    ["the server rejects the request", new StreamableHTTPError(401, "Denied")],
    ["the arguments are invalid", new McpError(ErrorCode.InvalidParams, "Bad")],
  ])("knows nothing changed when %s", async (_name, failure) => {
    mockCallTool.mockRejectedValue(failure);

    await expect(addTask()).resolves.toBeInstanceOf(McpToolRejectedError);
  });

  it("knows nothing changed when it can't connect", async () => {
    mockClientConnect.mockRejectedValue(new TypeError("fetch failed"));

    const error = await addTask();

    expect(error).not.toBeInstanceOf(McpToolOutcomeUnknownError);
    expect(mockCallTool).not.toHaveBeenCalled();
  });

  it("only creates Linear issues once the user allowed changes", async () => {
    const createIssue = () =>
      callMcpTool({
        emailAccountId: "email-account-1",
        integration: "linear",
        toolName: "save_issue",
        args: { title: "Fix login", team: "team-1" },
      });

    prisma.mcpConnection.findFirst.mockResolvedValue({
      canWrite: false,
    } as never);
    await expect(createIssue()).rejects.toThrow("not callable");
    expect(mockCallTool).not.toHaveBeenCalled();

    prisma.mcpConnection.findFirst.mockResolvedValue({
      canWrite: true,
    } as never);
    await createIssue();
    expect(mockCallTool).toHaveBeenCalledOnce();
  });

  it("only calls tools of the user's own server that they turned on", async () => {
    prisma.mcpIntegration.findFirst.mockResolvedValue({
      name: "custom_abc",
      displayName: "Knowledge base",
      serverUrl: "https://kb.example.com/mcp",
      authType: "API_TOKEN",
    } as never);
    prisma.mcpTool.findFirst.mockResolvedValue(null);

    await expect(
      callMcpTool({
        emailAccountId: "email-account-1",
        integration: "custom_abc",
        toolName: "delete_doc",
        args: {},
      }),
    ).rejects.toThrow("not callable");

    expect(mockCallTool).not.toHaveBeenCalled();
    expect(prisma.mcpTool.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          name: "delete_doc",
          isEnabled: true,
          connection: expect.objectContaining({
            emailAccountId: "email-account-1",
            isActive: true,
          }),
        }),
      }),
    );
  });
});

function addTask() {
  return callMcpTool({
    emailAccountId: "email-account-1",
    integration: "todoist",
    toolName: "add-tasks",
    args: { content: "private task" },
  }).catch((caught) => caught);
}
