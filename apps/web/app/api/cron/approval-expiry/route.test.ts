import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { captureExceptionMock, expireMock, updateCardsMock } = vi.hoisted(
  () => ({
    captureExceptionMock: vi.fn(),
    expireMock: vi.fn(),
    updateCardsMock: vi.fn(),
  }),
);

vi.mock("@/env", () => ({
  env: { CRON_SECRET: "cron-secret" },
}));
vi.mock("@/utils/error", () => ({
  captureException: (...args: unknown[]) => captureExceptionMock(...args),
}));
vi.mock("@/utils/action-approval.server", () => ({
  expireStaleApprovals: (...args: unknown[]) => expireMock(...args),
}));
vi.mock("@/utils/messaging/approval-requests", () => ({
  updateApprovalRequestCards: (...args: unknown[]) => updateCardsMock(...args),
}));
vi.mock("@/utils/middleware", async () => {
  const { createWithErrorTestMiddleware } = await vi.importActual<
    typeof import("@/__tests__/helpers")
  >("@/__tests__/helpers");

  return createWithErrorTestMiddleware();
});

import { GET, POST } from "./route";

describe("approval expiry cron route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    expireMock.mockResolvedValue(["action-1", "action-2"]);
    updateCardsMock.mockResolvedValue(undefined);
  });

  it("rejects requests without the cron bearer token", async () => {
    const response = await GET(
      new NextRequest("http://localhost:3000/api/cron/approval-expiry"),
      {} as never,
    );

    expect(response.status).toBe(401);
    expect(expireMock).not.toHaveBeenCalled();
    expect(captureExceptionMock).toHaveBeenCalledOnce();
  });

  it("expires stale requests and updates their chat cards", async () => {
    const response = await GET(
      new NextRequest("http://localhost:3000/api/cron/approval-expiry", {
        headers: { authorization: "Bearer cron-secret" },
      }),
      {} as never,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ expired: 2 });
    expect(expireMock).toHaveBeenCalledWith({ limit: 200 });
    expect(updateCardsMock).toHaveBeenCalledWith(
      expect.objectContaining({ executedActionIds: ["action-1", "action-2"] }),
    );
  });

  it("rejects POST requests without the cron secret in the body", async () => {
    const response = await POST(
      new NextRequest("http://localhost:3000/api/cron/approval-expiry", {
        method: "POST",
        body: JSON.stringify({ CRON_SECRET: "wrong-secret" }),
      }),
      {} as never,
    );

    expect(response.status).toBe(401);
    expect(expireMock).not.toHaveBeenCalled();
  });

  it("expires stale requests for an authorized POST request", async () => {
    const response = await POST(
      new NextRequest("http://localhost:3000/api/cron/approval-expiry", {
        method: "POST",
        body: JSON.stringify({ CRON_SECRET: "cron-secret" }),
      }),
      {} as never,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ expired: 2 });
    expect(captureExceptionMock).not.toHaveBeenCalled();
  });
});
