import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";
import { REDACTED_TEXT } from "@/utils/chat/soft-delete";

vi.mock("@/utils/prisma");
vi.mock("@/utils/middleware", async () => {
  const { createWithEmailAccountTestMiddleware } = await vi.importActual<
    typeof import("@/__tests__/helpers")
  >("@/__tests__/helpers");

  return createWithEmailAccountTestMiddleware();
});

import { GET } from "./route";

describe("user/about-you route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.emailAccount.findUnique.mockResolvedValue({
      learnedWritingStyle: "Short and direct.",
    } as any);
    prisma.replyMemory.count.mockResolvedValue(0);
    prisma.replyMemory.findMany.mockResolvedValue([]);
    prisma.chatMemory.findMany.mockResolvedValue([]);
    prisma.chatMemory.count.mockResolvedValue(0);
  });

  it("leaves out memories redacted when their chat was deleted", async () => {
    await getAboutYou();

    const where = {
      emailAccountId: "email-account-1",
      content: { not: REDACTED_TEXT },
    };
    expect(prisma.chatMemory.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where }),
    );
    expect(prisma.chatMemory.count).toHaveBeenCalledWith({ where });
  });

  it("counts preference memories toward the learned style instead of listing them", async () => {
    prisma.replyMemory.count.mockImplementation((async (args: any) =>
      args?.where?.kind === "PREFERENCE" ? 12 : 4) as any);

    const body = await getAboutYou();

    expect(prisma.replyMemory.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          emailAccountId: "email-account-1",
          kind: { not: "PREFERENCE" },
        },
      }),
    );
    expect(body).toMatchObject({
      learnedWritingStyle: "Short and direct.",
      learnedStylePreferenceCount: 12,
      replyMemoryCount: 4,
    });
  });

  it("links each reply memory to the sent reply it was last learned from", async () => {
    const updatedAt = new Date("2026-12-01T10:00:00.000Z");
    const learnedAt = new Date("2026-12-02T10:00:00.000Z");
    prisma.replyMemory.findMany.mockResolvedValue([
      {
        id: "memory-1",
        content: "Invoices go to billing@acme.com.",
        kind: "FACT",
        scopeType: "DOMAIN",
        scopeValue: "acme.com",
        updatedAt,
        _count: { sources: 3 },
        sources: [
          {
            createdAt: learnedAt,
            draftSendLog: {
              sentMessageId: "sent-message-1",
              executedAction: { executedRule: { threadId: "thread-1" } },
            },
          },
        ],
      },
      {
        id: "memory-2",
        content: "Offer a call before quoting.",
        kind: "PROCEDURE",
        scopeType: "GLOBAL",
        scopeValue: "",
        updatedAt,
        _count: { sources: 0 },
        sources: [],
      },
    ] as any);

    const body = await getAboutYou();

    expect(body.replyMemories).toEqual([
      {
        id: "memory-1",
        content: "Invoices go to billing@acme.com.",
        kind: "FACT",
        scopeType: "DOMAIN",
        scopeValue: "acme.com",
        updatedAt: updatedAt.toISOString(),
        sourceCount: 3,
        lastLearnedAt: learnedAt.toISOString(),
        lastSentReply: { threadId: "thread-1", messageId: "sent-message-1" },
      },
      {
        id: "memory-2",
        content: "Offer a call before quoting.",
        kind: "PROCEDURE",
        scopeType: "GLOBAL",
        scopeValue: "",
        updatedAt: updatedAt.toISOString(),
        sourceCount: 0,
        lastLearnedAt: null,
        lastSentReply: null,
      },
    ]);
  });
});

async function getAboutYou() {
  const response = await GET(
    new NextRequest("http://localhost:3000/api/user/about-you"),
    {} as never,
  );
  return response.json();
}
