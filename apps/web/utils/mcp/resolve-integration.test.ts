import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";
import { resolveMcpIntegration } from "./resolve-integration";

vi.mock("@/utils/prisma");

describe("resolveMcpIntegration", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    prisma.mcpConnection.findFirst.mockImplementation(
      (args) =>
        Promise.resolve({
          canWrite: args?.where?.emailAccountId === "account-with-write",
        }) as never,
    );
  });

  it("uses each account's own access", async () => {
    await expect(
      resolveMcpIntegration({
        name: "linear",
        emailAccountId: "read-only-account",
      }),
    ).resolves.toMatchObject({
      serverUrl: "https://mcp.linear.app/mcp/readonly",
      scopes: ["read"],
      writeTools: [],
      canWrite: false,
    });

    await expect(
      resolveMcpIntegration({
        name: "linear",
        emailAccountId: "account-with-write",
      }),
    ).resolves.toMatchObject({
      serverUrl: "https://mcp.linear.app/mcp",
      scopes: ["read", "write"],
      writeTools: ["save_issue"],
      canWrite: true,
    });
  });

  it("starts read-only when the account isn't connected yet", async () => {
    prisma.mcpConnection.findFirst.mockResolvedValue(null);

    await expect(
      resolveMcpIntegration({ name: "linear", emailAccountId: "account-1" }),
    ).resolves.toMatchObject({ canWrite: false, writeTools: [] });
  });

  it("doesn't need separate access for apps that grant changes on connect", async () => {
    await expect(
      resolveMcpIntegration({ name: "todoist", emailAccountId: "account-1" }),
    ).resolves.toMatchObject({ canWrite: true, writeTools: ["add-tasks"] });
    expect(prisma.mcpConnection.findFirst).not.toHaveBeenCalled();
  });
});
