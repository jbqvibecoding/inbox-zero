import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { envMock, captureExceptionMock, getAccountsMock, enqueueMock } =
  vi.hoisted(() => ({
    envMock: {
      CRON_SECRET: "cron-secret",
    },
    captureExceptionMock: vi.fn(),
    getAccountsMock: vi.fn(),
    enqueueMock: vi.fn(),
  }));

vi.mock("@/env", () => ({
  env: envMock,
}));

vi.mock("@/utils/error", () => ({
  captureException: (...args: unknown[]) => captureExceptionMock(...args),
}));

vi.mock("@/utils/ai/assistant/consolidate-chat-memories", () => ({
  getEmailAccountsToTidyChatMemories: () => getAccountsMock(),
}));

vi.mock("@/utils/queue/dispatch", () => ({
  enqueueBackgroundJob: (...args: unknown[]) => enqueueMock(...args),
}));

vi.mock("@/utils/middleware", async () => {
  const { createWithErrorTestMiddleware } = await vi.importActual<
    typeof import("@/__tests__/helpers")
  >("@/__tests__/helpers");

  return createWithErrorTestMiddleware();
});

import { GET } from "./route";

describe("chat memory consolidation cron route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    envMock.CRON_SECRET = "cron-secret";
    getAccountsMock.mockResolvedValue(["account-1", "account-2"]);
    enqueueMock.mockResolvedValue("vercel");
  });

  it("rejects requests without the cron bearer token", async () => {
    const response = await GET(
      new NextRequest(
        "http://localhost:3000/api/cron/chat-memory-consolidation",
      ),
      {} as never,
    );

    expect(response.status).toBe(401);
    expect(getAccountsMock).not.toHaveBeenCalled();
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("enqueues one tidy job per account, once per day", async () => {
    const response = await GET(
      new NextRequest(
        "http://localhost:3000/api/cron/chat-memory-consolidation",
        {
          headers: { authorization: "Bearer cron-secret" },
        },
      ),
      {} as never,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      accounts: 2,
      enqueued: 2,
    });
    expect(enqueueMock).toHaveBeenCalledTimes(2);
    expect(enqueueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: "chat-memory-consolidation",
        body: { emailAccountId: "account-1" },
        qstash: expect.objectContaining({
          path: "/api/cron/chat-memory-consolidation/account",
          deduplicationId: expect.stringMatching(
            /^chat-memory-consolidation:account-1:\d{4}-\d{2}-\d{2}$/,
          ),
        }),
      }),
    );
  });
});
