import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestLogger } from "@/__tests__/helpers";
import {
  MessagingProvider,
  MessagingRouteTargetType,
} from "@/generated/prisma/enums";
import { sendAutomationMessage } from "./messaging";

const { mockEnv } = vi.hoisted(() => ({
  mockEnv: { TELEGRAM_BOT_TOKEN: undefined as string | undefined },
}));

vi.mock("@/env", () => ({ env: mockEnv }));
vi.mock("@/utils/messaging/chat-sdk/adapters", () => ({
  getMessagingAdapterRegistry: vi.fn(),
}));

const fetchMock = vi.fn();

describe("sendAutomationMessage on Telegram", () => {
  beforeEach(() => {
    mockEnv.TELEGRAM_BOT_TOKEN = "bot-token";
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () =>
      Response.json({
        ok: true,
        result: { message_id: 7, chat: { id: 123 } },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("turns link previews off, because loading one opens a URL AI may have written", async () => {
    const sent = await send(
      "Dana wants a quote. https://example.com/?q=secret",
    );

    expect(sent).toEqual({ channelId: "telegram:123", messageId: "123:7" });
    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.telegram.org/botbot-token/sendMessage");
    expect(Object.fromEntries(new URLSearchParams(request.body))).toEqual({
      chat_id: "123",
      text: "Dana wants a quote. https://example.com/?q=secret",
      link_preview_options: '{"is_disabled":true}',
    });
  });

  it("shortens a message Telegram would refuse", async () => {
    await send("a".repeat(5000));

    const [, request] = fetchMock.mock.calls[0];
    const text = new URLSearchParams(request.body).get("text");
    expect(text).toHaveLength(4096);
  });

  it("reports a missing bot as a setup problem", async () => {
    mockEnv.TELEGRAM_BOT_TOKEN = undefined;

    await expect(send("Hello")).rejects.toThrow(
      "Telegram adapter is not configured",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

function send(text: string) {
  return sendAutomationMessage({
    channel: { provider: MessagingProvider.TELEGRAM, accessToken: null },
    route: {
      targetId: "123",
      targetType: MessagingRouteTargetType.DIRECT_MESSAGE,
    },
    text,
    logger: createTestLogger(),
  });
}
