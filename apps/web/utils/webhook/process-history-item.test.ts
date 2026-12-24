import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { processHistoryItem } from "@/utils/webhook/process-history-item";
import {
  createMockEmailProvider,
  getMockParsedMessage,
  ErrorProviders,
} from "@/__tests__/mocks/email-provider.mock";
import {
  getEmailAccount,
  getRule,
  createTestLogger,
} from "@/__tests__/helpers";
import { handleOutboundMessage } from "@/utils/reply-tracker/handle-outbound";
import { processAttachmentsForFiling } from "@/utils/drive/process-filing-attachments";
import {
  DraftReplyConfidence,
  ExecutedRuleStatus,
  SystemType,
  NewsletterStatus,
} from "@/generated/prisma/enums";
import prisma from "@/utils/prisma";
import { categorizeSender } from "@/utils/categorize/senders/categorize";
import { sendOtpPushNotification } from "@/utils/otp-push";
import { runRules } from "@/utils/ai/choose-rule/run-rules";
import { sendMobilePushNotification } from "@/utils/mobile-push";
import { processAssistantEmail } from "@/utils/assistant-email/process-assistant-email";
import { startRoutinesForEmail } from "@/utils/automation-jobs/email-trigger";
import { getFilebotEmail } from "@/utils/filebot/is-filebot-email";
import { SafeError } from "@/utils/error";
import type { ParsedMessageHeaders } from "@/utils/types";

vi.mock("@/utils/prisma", () => ({
  default: {
    executedRule: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
    newsletter: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
    },
  },
}));
vi.mock("@/utils/cold-email/is-cold-email", () => ({
  runColdEmailBlocker: vi
    .fn()
    .mockResolvedValue({ isColdEmail: false, reason: "hasPreviousEmail" }),
}));
vi.mock("@/utils/categorize/senders/categorize", () => ({
  categorizeSender: vi.fn(),
}));
vi.mock("@/utils/ai/choose-rule/run-rules", () => ({
  runRules: vi.fn(),
}));
vi.mock("@/utils/reply-tracker/handle-outbound", () => ({
  handleOutboundMessage: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/utils/drive/filing-engine", () => ({
  getFilableAttachments: vi.fn((message) => message.attachments ?? []),
}));
vi.mock("@/utils/drive/process-filing-attachments", () => ({
  processAttachmentsForFiling: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/utils/assistant-email/process-assistant-email", () => ({
  processAssistantEmail: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/utils/automation-jobs/email-trigger", () => ({
  startRoutinesForEmail: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/utils/otp-push", () => ({
  sendOtpPushNotification: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/utils/mobile-push", () => ({
  sendMobilePushNotification: vi.fn().mockResolvedValue(undefined),
}));

const logger = createTestLogger();

describe("Provider Edge Cases", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-01-01T01:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function getDefaultEmailAccount() {
    return {
      ...getEmailAccount(),
      autoCategorizeSenders: false,
      filingEnabled: false,
      filingPrompt: null,
      filingConfirmationSendEmail: true,
      draftReplyConfidence: DraftReplyConfidence.ALL_EMAILS,
      automationJobs: [],
    };
  }

  const baseOptions = {
    hasAutomationRules: false,
    hasAiAccess: false,
    rules: [],
    emailAccount: getDefaultEmailAccount(),
    logger,
  };

  it.each([
    ["older than 24 hours", -24 * 60 * 60 * 1000 - 1, false],
    ["exactly 24 hours", -24 * 60 * 60 * 1000, true],
    ["recent", -60_000, true],
    ["unknown", undefined, true],
    ["invalid", "invalid", true],
  ])("handles %s inbound mail", async (_description, age, shouldProcess) => {
    const message = getMockParsedMessage({
      internalDate: typeof age === "number" ? String(Date.now() + age) : age,
    });
    const provider = createMockEmailProvider();
    await processHistoryItem(
      { messageId: message.id, message },
      {
        ...baseOptions,
        provider,
        hasAutomationRules: true,
        hasAiAccess: true,
        emailAccount: {
          ...baseOptions.emailAccount,
          filingEnabled: true,
          filingPrompt: "File invoices",
          autoCategorizeSenders: true,
        },
      },
    );
    expect(sendOtpPushNotification).toHaveBeenCalledTimes(
      shouldProcess ? 1 : 0,
    );
    expect(runRules).toHaveBeenCalledTimes(shouldProcess ? 1 : 0);
    if (!shouldProcess) {
      expect(processAttachmentsForFiling).not.toHaveBeenCalled();
      expect(categorizeSender).not.toHaveBeenCalled();
    }
  });

  it("still handles old sent messages", async () => {
    const message = getMockParsedMessage({
      internalDate: String(Date.now() - 48 * 60 * 60 * 1000),
    });
    const provider = createMockEmailProvider({
      isSentMessage: vi.fn().mockReturnValue(true),
    });
    await processHistoryItem(
      { messageId: message.id, message },
      { ...baseOptions, provider },
    );
    expect(handleOutboundMessage).toHaveBeenCalled();
  });

  describe("Mail to the assistant address", () => {
    const userEmail = baseOptions.emailAccount.email;
    const assistantAddress = getFilebotEmail({ userEmail });

    beforeEach(() => {
      vi.mocked(prisma.executedRule.findFirst).mockResolvedValue(null);
      vi.mocked(runRules).mockResolvedValue([]);
    });

    function getMessage({
      age = 60_000,
      ...headers
    }: Partial<ParsedMessageHeaders> & { age?: number } = {}) {
      return getMockParsedMessage({
        internalDate: String(Date.now() - age),
        headers: {
          from: `User <${userEmail}>`,
          to: assistantAddress,
          subject: "What's on my calendar tomorrow?",
          date: new Date().toISOString(),
          ...headers,
        },
      });
    }

    async function processMessage(
      message: ReturnType<typeof getMessage>,
      { sent }: { sent: boolean },
    ) {
      const provider = createMockEmailProvider({
        isSentMessage: vi.fn().mockReturnValue(sent),
      });
      await processHistoryItem(
        { messageId: message.id, message },
        {
          ...baseOptions,
          provider,
          hasAutomationRules: true,
          hasAiAccess: true,
        },
      );
      return provider;
    }

    it.each([
      ["To", { to: assistantAddress }],
      ["Cc", { to: userEmail, cc: assistantAddress }],
      ["Bcc", { to: userEmail, bcc: assistantAddress }],
    ])("hands the user's request in %s to the assistant", async (_field, headers) => {
      const message = getMessage(headers);
      const provider = await processMessage(message, { sent: true });

      expect(processAssistantEmail).toHaveBeenCalledExactlyOnceWith({
        message,
        isStale: false,
        emailAccount: baseOptions.emailAccount,
        provider,
        logger,
      });
      expect(handleOutboundMessage).not.toHaveBeenCalled();
      expect(runRules).not.toHaveBeenCalled();
    });

    it("marks old requests as stale instead of dropping them", async () => {
      const message = getMessage({ age: 48 * 60 * 60 * 1000 });
      await processMessage(message, { sent: true });

      expect(processAssistantEmail).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ message, isStale: true }),
      );
    });

    it("still tracks a real email that copies the assistant", async () => {
      const message = getMessage({
        to: "colleague@example.com",
        cc: assistantAddress,
      });
      const provider = await processMessage(message, { sent: true });

      expect(handleOutboundMessage).toHaveBeenCalledExactlyOnceWith({
        emailAccount: baseOptions.emailAccount,
        message,
        provider,
        logger,
      });
      expect(processAssistantEmail).toHaveBeenCalledOnce();
    });

    it("runs rules on mail someone else sends to the address", async () => {
      const message = getMessage({ from: "Alex <alex@example.com>" });
      await processMessage(message, { sent: false });

      expect(processAssistantEmail).not.toHaveBeenCalled();
      expect(runRules).toHaveBeenCalledOnce();
    });

    it("ignores an unsent copy from the user's address", async () => {
      const message = getMessage();
      await processMessage(message, { sent: false });

      expect(processAssistantEmail).not.toHaveBeenCalled();
      expect(runRules).not.toHaveBeenCalled();
    });

    it("does not run rules on the inbox copy of an assistant reply", async () => {
      const message = getMessage({
        from: `Inbox Zero Assistant <${userEmail}>`,
        to: userEmail,
        "reply-to": `Inbox Zero Assistant <${assistantAddress}>`,
        subject: "Re: What's on my calendar tomorrow?",
      });
      await processMessage(message, { sent: false });

      expect(processAssistantEmail).not.toHaveBeenCalled();
      expect(runRules).not.toHaveBeenCalled();
    });

    it("runs rules when an outside sender sets the assistant as Reply-To", async () => {
      const message = getMessage({
        from: "Inbox Zero Assistant <alex@example.com>",
        to: userEmail,
        "reply-to": assistantAddress,
      });
      await processMessage(message, { sent: false });

      expect(runRules).toHaveBeenCalledOnce();
    });
  });

  describe("To Reply arrival alerts", () => {
    beforeEach(() => {
      vi.mocked(prisma.executedRule.findFirst).mockResolvedValue(null);
      vi.mocked(sendMobilePushNotification).mockResolvedValue(undefined);
      vi.mocked(runRules).mockResolvedValue([
        {
          rule: { ...getRule("Reply needed"), systemType: SystemType.TO_REPLY },
          status: ExecutedRuleStatus.APPLIED,
          createdAt: new Date(),
        },
      ]);
    });

    async function processArrival({
      isNewMessage = true,
      old = false,
      outbound = false,
      self = false,
    } = {}) {
      const message = getMockParsedMessage({
        id: "arrival-message",
        threadId: "provider-conversation",
        internalDate: String(Date.now() - (old ? 16 * 60_000 : 60_000)),
        subject: "Can you review this?",
        headers: {
          from: self
            ? baseOptions.emailAccount.email
            : "Alex Example <alex@example.com>",
          to: baseOptions.emailAccount.email,
          subject: "Can you review this?",
          date: new Date().toISOString(),
        },
      });
      const provider = createMockEmailProvider({
        isSentMessage: vi.fn().mockReturnValue(outbound),
      });
      await processHistoryItem(
        { messageId: message.id, message },
        {
          ...baseOptions,
          provider,
          hasAutomationRules: true,
          hasAiAccess: true,
          isNewMessage,
        },
      );
    }

    it("sends an alert with the provider thread id for a newly matched To Reply rule", async () => {
      await processArrival();
      expect(sendMobilePushNotification).toHaveBeenCalledExactlyOnceWith({
        userId: baseOptions.emailAccount.userId,
        deduplicationKey: `to-reply:${baseOptions.emailAccount.id}:arrival-message`,
        notification: {
          title: "Alex Example",
          subtitle: "Can you review this?",
          body: "Hello World",
          sound: "default",
          data: {
            threadId: "provider-conversation",
            emailAccountId: baseOptions.emailAccount.id,
            messageId: "arrival-message",
            type: "to_reply",
          },
        },
        logger,
      });
    });

    it.each([
      SystemType.FYI,
      null,
    ])("does not alert for system type %s", async (systemType) => {
      vi.mocked(runRules).mockResolvedValue([
        {
          rule: { ...getRule("Other rule"), systemType },
          status: ExecutedRuleStatus.APPLIED,
          createdAt: new Date(),
        },
      ]);
      await processArrival();
      expect(sendMobilePushNotification).not.toHaveBeenCalled();
    });

    it("does not alert outside the arrival path", async () => {
      await processArrival({ isNewMessage: false });
      expect(sendMobilePushNotification).not.toHaveBeenCalled();
    });

    it("defaults to no alert when arrival eligibility is omitted", async () => {
      const message = getMockParsedMessage({
        internalDate: String(Date.now() - 60_000),
      });
      await processHistoryItem(
        { messageId: message.id, message },
        {
          ...baseOptions,
          provider: createMockEmailProvider(),
          hasAutomationRules: true,
          hasAiAccess: true,
        },
      );
      expect(runRules).toHaveBeenCalledOnce();
      expect(sendMobilePushNotification).not.toHaveBeenCalled();
    });

    it("does not alert for old messages", async () => {
      await processArrival({ old: true });
      expect(sendMobilePushNotification).not.toHaveBeenCalled();
    });

    it("does not alert for outbound messages", async () => {
      await processArrival({ outbound: true });
      expect(sendMobilePushNotification).not.toHaveBeenCalled();
      expect(runRules).not.toHaveBeenCalled();
    });

    it("does not alert for self-sent mail even without a SENT label", async () => {
      await processArrival({ self: true });
      expect(sendMobilePushNotification).not.toHaveBeenCalled();
    });

    it("does not alert when the message already has an executed rule", async () => {
      vi.mocked(prisma.executedRule.findFirst).mockResolvedValue({
        id: "existing",
      } as never);
      await processArrival();
      expect(sendMobilePushNotification).not.toHaveBeenCalled();
      expect(runRules).not.toHaveBeenCalled();
    });

    it("continues processing when push delivery throws", async () => {
      vi.mocked(sendMobilePushNotification).mockRejectedValue(
        new Error("Push unavailable"),
      );
      await expect(processArrival()).resolves.toBeUndefined();
      expect(sendMobilePushNotification).toHaveBeenCalledOnce();
    });
  });

  describe("Routines that start on email", () => {
    const routine = {
      id: "routine-1",
      emailFrom: "@acme.com",
      emailSubject: null,
      emailCondition: null,
    };

    async function processMessage(
      options: Partial<Parameters<typeof processHistoryItem>[1]> = {},
      message = getMockParsedMessage({ internalDate: String(Date.now()) }),
    ) {
      await processHistoryItem(
        { messageId: message.id, message },
        {
          ...baseOptions,
          provider: createMockEmailProvider(),
          hasAiAccess: true,
          isNewMessage: true,
          emailAccount: {
            ...baseOptions.emailAccount,
            automationJobs: [routine],
          },
          ...options,
        },
      );
      return message;
    }

    it("starts them for new inbox mail, with or without rules", async () => {
      const message = await processMessage();
      await processMessage({ hasAutomationRules: true });

      expect(startRoutinesForEmail).toHaveBeenCalledTimes(2);
      expect(startRoutinesForEmail).toHaveBeenCalledWith(
        expect.objectContaining({ routines: [routine], message }),
      );
    });

    it("doesn't start them again when a known message changes", async () => {
      await processMessage({ isNewMessage: false });

      expect(startRoutinesForEmail).not.toHaveBeenCalled();
    });

    it("doesn't start them on mail the user sent, old mail or unsubscribed senders", async () => {
      await processMessage({
        provider: createMockEmailProvider({
          isSentMessage: vi.fn().mockReturnValue(true),
        }),
      });
      await processMessage(
        {},
        getMockParsedMessage({
          internalDate: String(Date.now() - 48 * 60 * 60 * 1000),
        }),
      );
      vi.mocked(prisma.newsletter.findFirst).mockResolvedValueOnce({
        id: "unsubscribed",
      } as never);
      await processMessage();

      expect(startRoutinesForEmail).not.toHaveBeenCalled();
    });

    it("still files attachments when starting them fails", async () => {
      vi.mocked(startRoutinesForEmail).mockRejectedValueOnce(
        new Error("Database is down"),
      );

      await processMessage(
        {
          emailAccount: {
            ...baseOptions.emailAccount,
            automationJobs: [routine],
            filingEnabled: true,
            filingPrompt: "File invoices",
          },
        },
        getMockParsedMessage({
          internalDate: String(Date.now()),
          attachments: [{ filename: "invoice.pdf" }] as never,
        }),
      );

      expect(processAttachmentsForFiling).toHaveBeenCalledOnce();
    });
  });

  describe("Gmail-specific errors", () => {
    it("handles Gmail 'not found' error gracefully (message was deleted)", async () => {
      const provider = ErrorProviders.gmailNotFound();

      // Should not throw - the error is caught and logged
      await expect(
        processHistoryItem(
          { messageId: "deleted-msg", threadId: "thread-123" },
          { ...baseOptions, provider },
        ),
      ).resolves.toBeUndefined();
    });

    it("throws on Gmail rate limit errors (to be caught by webhook handler)", async () => {
      const provider = ErrorProviders.gmailRateLimit();

      await expect(
        processHistoryItem(
          { messageId: "msg-123", threadId: "thread-123" },
          { ...baseOptions, provider },
        ),
      ).rejects.toThrow("Rate limit exceeded");
    });

    it("throws on Gmail quota exceeded errors", async () => {
      const provider = ErrorProviders.gmailQuotaExceeded();

      await expect(
        processHistoryItem(
          { messageId: "msg-123", threadId: "thread-123" },
          { ...baseOptions, provider },
        ),
      ).rejects.toThrow("Quota exceeded");
    });
  });

  describe("Outlook-specific errors", () => {
    it("handles Outlook ErrorItemNotFound gracefully", async () => {
      const provider = ErrorProviders.outlookNotFound();

      // Should not throw - similar to Gmail not found
      await expect(
        processHistoryItem(
          { messageId: "deleted-msg", threadId: "thread-123" },
          { ...baseOptions, provider },
        ),
      ).resolves.toBeUndefined();
    });

    it("throws on Outlook throttling errors", async () => {
      const provider = ErrorProviders.outlookThrottling();

      await expect(
        processHistoryItem(
          { messageId: "msg-123", threadId: "thread-123" },
          { ...baseOptions, provider },
        ),
      ).rejects.toThrow("Too many requests");
    });
  });

  describe("OAuth/Auth errors", () => {
    it("throws on invalid_grant errors (caught higher up)", async () => {
      const provider = ErrorProviders.invalidGrant();

      await expect(
        processHistoryItem(
          { messageId: "msg-123", threadId: "thread-123" },
          { ...baseOptions, provider },
        ),
      ).rejects.toThrow("invalid_grant");
    });
  });

  describe("Known processing errors", () => {
    it("handles safe errors without forwarding them to webhook error handlers", async () => {
      const provider = createMockEmailProvider({
        getMessage: vi.fn().mockResolvedValue(
          getMockParsedMessage({
            labelIds: ["INBOX"],
          }),
        ),
        isSentMessage: vi.fn().mockReturnValue(false),
      });
      vi.mocked(runRules).mockRejectedValueOnce(
        new SafeError("Expected processing limitation"),
      );

      await expect(
        processHistoryItem(
          { messageId: "msg-123", threadId: "thread-123" },
          {
            ...baseOptions,
            provider,
            hasAutomationRules: true,
            hasAiAccess: true,
          },
        ),
      ).resolves.toBeUndefined();
      expect(runRules).toHaveBeenCalledOnce();
    });
  });

  describe("Network errors", () => {
    it("throws on network errors (to trigger retry logic)", async () => {
      const provider = ErrorProviders.networkError();

      await expect(
        processHistoryItem(
          { messageId: "msg-123", threadId: "thread-123" },
          { ...baseOptions, provider },
        ),
      ).rejects.toThrow("fetch failed");
    });
  });

  describe("Message processing", () => {
    it("blocks unsubscribed senders when the provider changes address casing", async () => {
      vi.mocked(prisma.newsletter.findFirst).mockResolvedValueOnce({
        id: "newsletter-1",
      } as any);
      const provider = createMockEmailProvider({
        getMessage: vi.fn().mockResolvedValue(
          getMockParsedMessage({
            labelIds: ["INBOX"],
            headers: {
              from: "Sender <Sender@Example.COM>",
              to: "user@test.com",
              subject: "Test",
              date: "2024-01-01",
            },
          }),
        ),
        isSentMessage: vi.fn().mockReturnValue(false),
      });

      await processHistoryItem(
        { messageId: "msg-123", threadId: "thread-123" },
        { ...baseOptions, provider },
      );

      expect(prisma.newsletter.findFirst).toHaveBeenCalledWith({
        where: {
          emailAccountId: baseOptions.emailAccount.id,
          email: {
            equals: "sender@example.com",
            mode: "insensitive",
          },
          status: NewsletterStatus.UNSUBSCRIBED,
        },
      });
      expect(provider.blockUnsubscribedEmail).toHaveBeenCalledWith("msg-123");
      expect(sendOtpPushNotification).not.toHaveBeenCalled();
    });

    it("sends OTP notifications after the unsubscribe check passes", async () => {
      const parsedMessage = getMockParsedMessage({
        labelIds: ["INBOX"],
        headers: {
          from: "Security <security@example.com>",
          to: "user@test.com",
          subject: "Your verification code is 123456",
          date: "2026-07-31T12:00:00.000Z",
        },
      });
      const provider = createMockEmailProvider({
        getMessage: vi.fn().mockResolvedValue(parsedMessage),
        isSentMessage: vi.fn().mockReturnValue(false),
      });

      await processHistoryItem(
        { messageId: parsedMessage.id, threadId: parsedMessage.threadId },
        { ...baseOptions, provider },
      );

      expect(sendOtpPushNotification).toHaveBeenCalledWith({
        emailAccountId: baseOptions.emailAccount.id,
        userId: baseOptions.emailAccount.userId,
        message: parsedMessage,
        logger,
      });
    });

    it("does not store an address-only header as the sender display name", async () => {
      const provider = createMockEmailProvider({
        getMessage: vi.fn().mockResolvedValue(
          getMockParsedMessage({
            labelIds: ["INBOX"],
            headers: {
              from: "Sender@Example.COM",
              to: "user@test.com",
              subject: "Test",
              date: "2024-01-01",
            },
          }),
        ),
        isSentMessage: vi.fn().mockReturnValue(false),
      });
      const emailAccount = {
        ...getDefaultEmailAccount(),
        autoCategorizeSenders: true,
      };

      await processHistoryItem(
        { messageId: "msg-123", threadId: "thread-123" },
        {
          ...baseOptions,
          emailAccount,
          hasAiAccess: true,
          provider,
        },
      );

      expect(categorizeSender).toHaveBeenCalledWith(
        "sender@example.com",
        emailAccount,
        provider,
        undefined,
        undefined,
      );
    });

    it("still runs rules when the sender address cannot be parsed", async () => {
      const provider = createMockEmailProvider({
        getMessage: vi.fn().mockResolvedValue(
          getMockParsedMessage({
            labelIds: ["INBOX"],
            headers: {
              from: "",
              to: "user@test.com",
              subject: "Test",
              date: "2024-01-01",
            },
          }),
        ),
        isSentMessage: vi.fn().mockReturnValue(false),
      });

      await processHistoryItem(
        { messageId: "msg-123", threadId: "thread-123" },
        {
          ...baseOptions,
          emailAccount: {
            ...getDefaultEmailAccount(),
            autoCategorizeSenders: true,
          },
          hasAiAccess: true,
          hasAutomationRules: true,
          provider,
        },
      );

      expect(categorizeSender).not.toHaveBeenCalled();
      expect(runRules).toHaveBeenCalledOnce();
    });

    it("categorizes when any sender casing variant has no category", async () => {
      vi.mocked(prisma.newsletter.findFirst).mockResolvedValueOnce(null);
      vi.mocked(prisma.newsletter.findMany).mockResolvedValue([
        { categoryId: "category-1" },
        { categoryId: null },
      ] as any);
      const provider = createMockEmailProvider({
        getMessage: vi.fn().mockResolvedValue(
          getMockParsedMessage({
            labelIds: ["INBOX"],
            headers: {
              from: "Sender <Sender@Example.COM>",
              to: "user@test.com",
              subject: "Test",
              date: "2024-01-01",
            },
          }),
        ),
        isSentMessage: vi.fn().mockReturnValue(false),
      });

      await processHistoryItem(
        { messageId: "msg-123", threadId: "thread-123" },
        {
          ...baseOptions,
          emailAccount: {
            ...getDefaultEmailAccount(),
            autoCategorizeSenders: true,
          },
          hasAiAccess: true,
          provider,
        },
      );

      expect(prisma.newsletter.findMany).toHaveBeenCalledOnce();
      expect(categorizeSender).toHaveBeenCalledOnce();
    });

    it("processes inbox messages correctly", async () => {
      const provider = createMockEmailProvider({
        getMessage: vi.fn().mockResolvedValue(
          getMockParsedMessage({
            labelIds: ["INBOX"],
          }),
        ),
        isSentMessage: vi.fn().mockReturnValue(false),
      });

      await processHistoryItem(
        { messageId: "msg-123", threadId: "thread-123" },
        { ...baseOptions, provider },
      );

      expect(provider.getMessage).toHaveBeenCalledWith("msg-123");
    });

    it("handles sent messages via handleOutboundMessage", async () => {
      const provider = createMockEmailProvider({
        getMessage: vi.fn().mockResolvedValue(
          getMockParsedMessage({
            labelIds: ["SENT"],
            headers: {
              from: "user@test.com",
              to: "recipient@example.com",
              subject: "Test",
              date: "2024-01-01",
            },
          }),
        ),
        isSentMessage: vi.fn().mockReturnValue(true),
      });

      await processHistoryItem(
        { messageId: "msg-123", threadId: "thread-123" },
        { ...baseOptions, provider },
      );

      expect(handleOutboundMessage).toHaveBeenCalled();
    });

    it("skips outbound handling for filebot notification messages", async () => {
      const provider = createMockEmailProvider({
        getMessage: vi.fn().mockResolvedValue(
          getMockParsedMessage({
            labelIds: ["SENT"],
            headers: {
              from: "Inbox Zero Assistant <user@test.com>",
              to: "user@test.com",
              "reply-to": "Inbox Zero Assistant <user+ai@test.com>",
              subject: "Filed your document",
              date: "2024-01-01",
            },
          }),
        ),
        isSentMessage: vi.fn().mockReturnValue(true),
      });

      await processHistoryItem(
        { messageId: "msg-123", threadId: "thread-123" },
        { ...baseOptions, provider },
      );

      expect(handleOutboundMessage).not.toHaveBeenCalled();
    });
  });

  describe("Error message detection", () => {
    it("handles Outlook ResourceNotFound error", async () => {
      const provider = createMockEmailProvider({
        getMessage: vi
          .fn()
          .mockRejectedValue(new Error("ResourceNotFound: Item not found")),
      });

      await expect(
        processHistoryItem(
          { messageId: "msg-123", threadId: "thread-123" },
          { ...baseOptions, provider },
        ),
      ).resolves.toBeUndefined();
    });

    it("handles Outlook 'not found in the store' error", async () => {
      const provider = createMockEmailProvider({
        getMessage: vi
          .fn()
          .mockRejectedValue(new Error("The item was not found in the store")),
      });

      await expect(
        processHistoryItem(
          { messageId: "msg-123", threadId: "thread-123" },
          { ...baseOptions, provider },
        ),
      ).resolves.toBeUndefined();
    });

    it("handles Outlook itemNotFound code", async () => {
      const provider = createMockEmailProvider({
        getMessage: vi.fn().mockRejectedValue(
          Object.assign(new Error("Not found"), {
            code: "itemNotFound",
          }),
        ),
      });

      await expect(
        processHistoryItem(
          { messageId: "msg-123", threadId: "thread-123" },
          { ...baseOptions, provider },
        ),
      ).resolves.toBeUndefined();
    });
  });

  describe("Pre-fetched message support", () => {
    it("uses pre-fetched message when provided instead of fetching", async () => {
      const preFetchedMessage = getMockParsedMessage({
        id: "pre-fetched-msg",
        labelIds: ["INBOX"],
      });

      const provider = createMockEmailProvider({
        getMessage: vi
          .fn()
          .mockResolvedValue(
            getMockParsedMessage({ id: "should-not-be-used" }),
          ),
        isSentMessage: vi.fn().mockReturnValue(false),
      });

      await processHistoryItem(
        {
          messageId: "pre-fetched-msg",
          threadId: "thread-123",
          message: preFetchedMessage,
        },
        { ...baseOptions, provider },
      );

      // getMessage should NOT be called since we passed a pre-fetched message
      expect(provider.getMessage).not.toHaveBeenCalled();
    });

    it("fetches message when not pre-fetched", async () => {
      const provider = createMockEmailProvider({
        getMessage: vi.fn().mockResolvedValue(
          getMockParsedMessage({
            labelIds: ["INBOX"],
          }),
        ),
        isSentMessage: vi.fn().mockReturnValue(false),
      });

      await processHistoryItem(
        { messageId: "msg-123", threadId: "thread-123" },
        { ...baseOptions, provider },
      );

      // getMessage should be called since no message was pre-fetched
      expect(provider.getMessage).toHaveBeenCalledWith("msg-123");
    });

    it("processes pre-fetched sent message correctly", async () => {
      const preFetchedMessage = getMockParsedMessage({
        id: "sent-msg",
        labelIds: ["SENT"],
        headers: {
          from: "user@test.com",
          to: "recipient@example.com",
          subject: "Test",
          date: "2024-01-01",
        },
      });

      const provider = createMockEmailProvider({
        getMessage: vi.fn(),
        isSentMessage: vi.fn().mockReturnValue(true),
      });

      await processHistoryItem(
        {
          messageId: "sent-msg",
          threadId: "thread-123",
          message: preFetchedMessage,
        },
        { ...baseOptions, provider },
      );

      expect(provider.getMessage).not.toHaveBeenCalled();
      expect(handleOutboundMessage).toHaveBeenCalled();
    });

    it("still processes attachments when rules were already run for the message", async () => {
      vi.mocked(prisma.executedRule.findFirst).mockResolvedValue({
        id: "executed-rule-1",
      } as any);

      const attachment = {
        attachmentId: "attachment-1",
        headers: {
          "content-description": "invoice",
          "content-id": "attachment-1",
          "content-transfer-encoding": "base64",
          "content-type": "application/pdf",
        },
        filename: "invoice.pdf",
        mimeType: "application/pdf",
        size: 123,
      };
      const message = getMockParsedMessage({
        id: "msg-123",
        threadId: "thread-123",
        labelIds: ["INBOX"],
        attachments: [attachment],
      });
      const provider = createMockEmailProvider({
        getMessage: vi.fn().mockResolvedValue(message),
        isSentMessage: vi.fn().mockReturnValue(false),
      });
      const emailAccount = {
        ...getDefaultEmailAccount(),
        filingEnabled: true,
        filingPrompt: "File invoices",
      };

      await processHistoryItem(
        { messageId: "msg-123", threadId: "thread-123" },
        {
          ...baseOptions,
          provider,
          hasAiAccess: true,
          hasAutomationRules: true,
          emailAccount,
        },
      );

      expect(processAttachmentsForFiling).toHaveBeenCalledWith(
        expect.objectContaining({
          attachments: [attachment],
          emailProvider: provider,
          message,
        }),
      );
    });
  });
});
