import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";
import { createTestLogger, getEmailAccount } from "@/__tests__/helpers";
import {
  createMockEmailProvider,
  getMockParsedMessage,
} from "@/__tests__/mocks/email-provider.mock";
import { Prisma } from "@/generated/prisma/client";
import prisma from "@/utils/__mocks__/prisma";
import { aiProcessAssistantChat } from "@/utils/ai/assistant/chat";
import { collectAssistantUiMessage } from "@/utils/ai/assistant/collect-assistant-ui-message";
import { processFilingReply } from "@/utils/drive/handle-filing-reply";
import type { ParsedMessage, ParsedMessageHeaders } from "@/utils/types";
import { processAssistantEmail } from "./process-assistant-email";

const { mockEnv } = vi.hoisted(() => ({
  mockEnv: { emailSendEnabled: true },
}));

vi.mock("@/env", () => ({
  env: {
    NODE_ENV: "test",
    NEXT_PUBLIC_BASE_URL: "https://app.example.com",
    NEXT_PUBLIC_BRAND_NAME: "Inbox Zero",
    get NEXT_PUBLIC_EMAIL_SEND_ENABLED() {
      return mockEnv.emailSendEnabled;
    },
  },
}));
vi.mock("@/utils/prisma");
vi.mock("@/utils/ai/assistant/chat", () => ({
  aiProcessAssistantChat: vi.fn(),
}));
vi.mock(
  "@/utils/ai/assistant/collect-assistant-ui-message",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/utils/ai/assistant/collect-assistant-ui-message")
    >()),
    collectAssistantUiMessage: vi.fn(),
  }),
);
vi.mock("@/utils/drive/handle-filing-reply", () => ({
  processFilingReply: vi.fn(),
}));
vi.mock("@/utils/ai/assistant/get-inbox-stats-for-chat-context", () => ({
  getInboxStatsForChatContext: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/utils/ai/assistant/get-recent-chat-memories", () => ({
  getRecentChatMemories: vi.fn().mockResolvedValue([]),
}));

const logger = createTestLogger();
const userEmail = "user@test.com";
const assistantAddress = "user+ai@test.com";
const chatId = "email-email-account-id-thread-1";

describe("processAssistantEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEnv.emailSendEnabled = true;
    prisma.chat.findUnique.mockResolvedValue(null);
    prisma.chat.upsert.mockResolvedValue({
      lastSeenRulesRevision: null,
      messages: [],
      compactions: [],
    } as never);
    prisma.chatMessage.create.mockResolvedValue({} as never);
    vi.mocked(aiProcessAssistantChat).mockResolvedValue({} as never);
    mockAssistantParts([
      { type: "text", text: "You have two meetings tomorrow." },
    ]);
    vi.mocked(processFilingReply).mockResolvedValue(true);
  });

  it("replies in the thread to the user only, as the assistant", async () => {
    const provider = await run();

    expect(provider.sendEmailWithHtml).toHaveBeenCalledExactlyOnceWith(
      {
        replyToEmail: {
          threadId: "thread-1",
          headerMessageId: "<request-1@test.com>",
          references: "<earlier@test.com>",
          messageId: "request-1",
        },
        to: userEmail,
        from: `Inbox Zero Assistant <${userEmail}>`,
        replyTo: `Inbox Zero Assistant <${assistantAddress}>`,
        subject: "Re: Tomorrow",
        messageHtml: expect.stringContaining(
          "<p>You have two meetings tomorrow.</p>",
        ),
      },
      { preserveThreadSubject: true },
    );
    const html = getReplyHtml(provider);
    expect(html).toContain(
      `href="https://app.example.com/email-account-id/assistant?chatId=${chatId}"`,
    );
    expect(html).not.toContain("Review and confirm");
  });

  it("runs the request as a chat named after the subject", async () => {
    const message = getRequest();
    const earlier = getMockParsedMessage({ id: "earlier-1" });
    await run({ message, threadMessages: [earlier, message] });

    expect(prisma.chat.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: {
          id: chatId,
          emailAccountId: "email-account-id",
          name: "Tomorrow",
        },
      }),
    );
    expect(prisma.chatMessage.create).toHaveBeenNthCalledWith(1, {
      data: expect.objectContaining({
        id: "email-email-account-id-request-1",
        role: "user",
        parts: [{ type: "text", text: "What's on my calendar tomorrow?" }],
      }),
    });
    expect(aiProcessAssistantChat).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId,
        responseSurface: "email",
        emailRequest: { message, threadMessages: [earlier, message] },
      }),
    );
    expect(prisma.chatMessage.create).toHaveBeenNthCalledWith(2, {
      data: expect.objectContaining({
        id: "email-email-account-id-request-1-assistant",
        role: "assistant",
      }),
    });
  });

  it("links to the app when something needs confirming", async () => {
    mockAssistantParts([
      {
        type: "tool-replyEmail",
        toolCallId: "call-1",
        state: "output-available",
        input: {},
        output: { requiresConfirmation: true, confirmationState: "pending" },
      },
      { type: "text", text: "Your reply is ready to review." },
    ]);

    const provider = await run();

    expect(getReplyHtml(provider)).toContain(
      "<strong>Review and confirm in Inbox Zero</strong>",
    );
  });

  it("apologizes when the assistant fails", async () => {
    vi.mocked(aiProcessAssistantChat).mockRejectedValue(new Error("No model"));

    const provider = await run();

    expect(getReplyHtml(provider)).toContain(
      "Sorry, I ran into an error processing your email.",
    );
    expect(prisma.chatMessage.create).toHaveBeenCalledOnce();
  });

  it("does not answer the same email twice", async () => {
    prisma.chatMessage.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
        meta: { target: ["id"] },
      }),
    );

    const provider = await run();

    expect(prisma.chatMessage.create).toHaveBeenCalledOnce();
    expect(aiProcessAssistantChat).not.toHaveBeenCalled();
    expect(provider.sendEmailWithHtml).not.toHaveBeenCalled();
  });

  it("uses the subject as the request for a bare forward", async () => {
    await run({
      message: getRequest({
        textPlain:
          "---------- Forwarded message ---------\nFrom: News <news@example.com>\nDate: Mon, Jan 1, 2024\nSubject: Weekly\nTo: <user@test.com>\n\nFive stories you missed.",
        headers: { subject: "Fwd: Weekly" },
      }),
    });

    expect(prisma.chatMessage.create).toHaveBeenNthCalledWith(1, {
      data: expect.objectContaining({
        parts: [{ type: "text", text: "Fwd: Weekly" }],
      }),
    });
  });

  it.each([
    ["the request is old", { isStale: true }, true],
    ["email sending is disabled", {}, false],
  ])("does nothing when %s", async (_case, options, emailSendEnabled) => {
    mockEnv.emailSendEnabled = emailSendEnabled;

    const provider = await run(options);

    expect(prisma.chat.findUnique).toHaveBeenCalledOnce();
    expect(prisma.chat.upsert).not.toHaveBeenCalled();
    expect(aiProcessAssistantChat).not.toHaveBeenCalled();
    expect(provider.sendEmailWithHtml).not.toHaveBeenCalled();
  });

  describe("replies to filing notifications", () => {
    function getFilingReply(headers: Partial<ParsedMessageHeaders> = {}) {
      return getRequest({
        textPlain: "Move it to Taxes",
        headers: {
          subject: "Re: ✓ Filed Receipt.pdf",
          "in-reply-to": "<notification-1@test.com>",
          ...headers,
        },
      });
    }

    it("go to the filing flow", async () => {
      const message = getFilingReply();
      const threadMessages = [getFilingNotification(), message];

      const provider = await run({ message, threadMessages });

      expect(processFilingReply).toHaveBeenCalledWith(
        expect.objectContaining({ message, threadMessages }),
      );
      expect(aiProcessAssistantChat).not.toHaveBeenCalled();
      expect(provider.sendEmailWithHtml).not.toHaveBeenCalled();
    });

    it("go to the filing flow without In-Reply-To", async () => {
      const message = getFilingReply({ "in-reply-to": undefined });

      await run({
        message,
        threadMessages: [getFilingNotification(), message],
      });

      expect(processFilingReply).toHaveBeenCalledOnce();
      expect(aiProcessAssistantChat).not.toHaveBeenCalled();
    });

    it("are still applied when old", async () => {
      const message = getFilingReply();

      await run({
        message,
        threadMessages: [getFilingNotification(), message],
        isStale: true,
      });

      expect(processFilingReply).toHaveBeenCalledOnce();
    });

    it("are answered as requests when the thread has no filings", async () => {
      vi.mocked(processFilingReply).mockResolvedValue(false);
      const message = getFilingReply();

      const provider = await run({
        message,
        threadMessages: [getFilingNotification(), message],
      });

      expect(aiProcessAssistantChat).toHaveBeenCalledOnce();
      expect(provider.sendEmailWithHtml).toHaveBeenCalledOnce();
    });

    it("stay with the assistant once the thread has a chat", async () => {
      prisma.chat.findUnique.mockResolvedValue({ id: chatId } as never);
      const message = getFilingReply();

      await run({
        message,
        threadMessages: [getFilingNotification(), message],
      });

      expect(processFilingReply).not.toHaveBeenCalled();
      expect(aiProcessAssistantChat).toHaveBeenCalledOnce();
    });

    it("do not include a forward of the filed email", async () => {
      const receipt = getMockParsedMessage({
        id: "receipt-1",
        threadId: "thread-1",
        headers: {
          from: "billing@vendor.example",
          to: userEmail,
          subject: "Receipt",
          date: "2024-01-01T00:00:00Z",
          "message-id": "<receipt-1@vendor.example>",
        },
      });
      const message = getRequest({
        textPlain: "What's the total?",
        headers: {
          subject: "Fwd: Receipt",
          "in-reply-to": "<receipt-1@vendor.example>",
        },
      });

      await run({
        message,
        threadMessages: [receipt, getFilingNotification(), message],
      });

      expect(processFilingReply).not.toHaveBeenCalled();
      expect(aiProcessAssistantChat).toHaveBeenCalledOnce();
    });
  });
});

async function run({
  message = getRequest(),
  threadMessages = [message],
  isStale = false,
}: {
  message?: ParsedMessage;
  threadMessages?: ParsedMessage[];
  isStale?: boolean;
} = {}) {
  const provider = createMockEmailProvider({
    getThreadMessages: vi.fn().mockResolvedValue(threadMessages),
    sendEmailWithHtml: vi
      .fn()
      .mockResolvedValue({ messageId: "reply-1", threadId: "thread-1" }),
  });

  await processAssistantEmail({
    message,
    isStale,
    emailAccount: getEmailAccount(),
    provider,
    logger,
  });

  return provider;
}

function getRequest({
  textPlain = "What's on my calendar tomorrow?",
  headers = {},
}: {
  textPlain?: string;
  headers?: Partial<ParsedMessageHeaders>;
} = {}) {
  const subject = headers.subject ?? "Tomorrow";

  return getMockParsedMessage({
    id: "request-1",
    threadId: "thread-1",
    labelIds: ["SENT"],
    subject,
    textPlain,
    textHtml: undefined,
    headers: {
      from: `User <${userEmail}>`,
      to: assistantAddress,
      date: "2024-01-01T00:00:00Z",
      "message-id": "<request-1@test.com>",
      references: "<earlier@test.com>",
      ...headers,
      subject,
    },
  });
}

function getFilingNotification() {
  return getMockParsedMessage({
    id: "notification-1",
    threadId: "thread-1",
    headers: {
      from: `Inbox Zero Assistant <${userEmail}>`,
      to: userEmail,
      "reply-to": `Inbox Zero Assistant <${assistantAddress}>`,
      subject: "✓ Filed Receipt.pdf",
      date: "2024-01-01T00:00:00Z",
      "message-id": "<notification-1@test.com>",
    },
  });
}

function mockAssistantParts(parts: unknown[]) {
  vi.mocked(collectAssistantUiMessage).mockImplementation(
    async ({ assistantMessageId }) =>
      ({
        id: assistantMessageId,
        role: "assistant",
        parts,
      }) as UIMessage,
  );
}

function getReplyHtml(provider: ReturnType<typeof createMockEmailProvider>) {
  return vi.mocked(provider.sendEmailWithHtml).mock.calls[0][0].messageHtml;
}
