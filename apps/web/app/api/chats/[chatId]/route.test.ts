import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";

vi.mock("@/utils/prisma");

vi.mock("@/utils/middleware", async () => {
  const { createWithEmailAccountTestMiddleware } = await vi.importActual<
    typeof import("@/__tests__/helpers")
  >("@/__tests__/helpers");

  return createWithEmailAccountTestMiddleware();
});

import { GET, PATCH } from "./route";

describe("GET /api/chats/[chatId]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the latest messages in order and says when there are earlier ones", async () => {
    // Newest first, as the query asks for them.
    prisma.chat.findFirst.mockResolvedValue({
      id: "chat-1",
      messages: [{ id: "third" }, { id: "second" }, { id: "first" }],
    } as never);

    const limited = await getChat("?limit=2");
    const all = await getChat("");

    expect(limited).toMatchObject({
      messages: [{ id: "second" }, { id: "third" }],
      hasEarlierMessages: true,
    });
    expect(all).toMatchObject({
      messages: [{ id: "first" }, { id: "second" }, { id: "third" }],
      hasEarlierMessages: false,
    });
  });

  async function getChat(query: string) {
    const response = await GET(
      new Request(`http://localhost/api/chats/chat-1${query}`) as never,
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );
    expect(response.status).toBe(200);
    return response.json();
  }
});

describe("PATCH /api/chats/[chatId]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 400 when only unknown fields are provided", async () => {
    const request = new Request("http://localhost/api/chats/chat-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ unsupportedField: true }),
    });

    const response = await PATCH(request as never, {
      params: Promise.resolve({ chatId: "chat-1" }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "At least one field must be provided.",
    });
    expect(prisma.chat.updateMany).not.toHaveBeenCalled();
  });

  it("returns 400 when no updatable fields are provided", async () => {
    const request = new Request("http://localhost/api/chats/chat-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });

    const response = await PATCH(request as never, {
      params: Promise.resolve({ chatId: "chat-1" }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "At least one field must be provided.",
    });
  });
});
