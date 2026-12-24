/**
 * Integration test: mail the user sends to their assistant address →
 * processHistoryItem → a reply in the same thread.
 *
 * Prisma and the model are mocked. Routing, the reply email and its threading
 * run against the Gmail and Outlook emulators.
 *
 * Usage:
 *   pnpm test-integration assistant-email-flow
 */

import { createUIMessageStream } from "ai";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { createTestLogger, getEmailAccount } from "@/__tests__/helpers";
import { DraftReplyConfidence } from "@/generated/prisma/enums";
import prisma from "@/utils/__mocks__/prisma";
import { aiProcessAssistantChat } from "@/utils/ai/assistant/chat";
import { runRules } from "@/utils/ai/choose-rule/run-rules";
import { processAssistantEmail } from "@/utils/assistant-email/process-assistant-email";
import {
  extractEmailAddress,
  extractEmailAddresses,
  extractNameFromEmail,
} from "@/utils/email";
import type { EmailProvider } from "@/utils/email/types";
import { getFilebotEmail } from "@/utils/filebot/is-filebot-email";
import { handleOutboundMessage } from "@/utils/reply-tracker/handle-outbound";
import type { ParsedMessage } from "@/utils/types";
import { processHistoryItem } from "@/utils/webhook/process-history-item";
import { createGmailTestHarness, createOutlookTestHarness } from "./helpers";

vi.mock("@/utils/prisma");

// Spied, not replaced: the webhook answers in the background, and the test
// awaits that run before reading the thread.
vi.mock("@/utils/assistant-email/process-assistant-email", { spy: true });

vi.mock("@/utils/ai/assistant/chat", () => ({
  aiProcessAssistantChat: vi.fn(),
}));

vi.mock("@/utils/ai/assistant/get-inbox-stats-for-chat-context", () => ({
  getInboxStatsForChatContext: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/utils/ai/assistant/get-recent-chat-memories", () => ({
  getRecentChatMemories: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/utils/ai/choose-rule/run-rules", () => ({
  runRules: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/utils/reply-tracker/handle-outbound", () => ({
  handleOutboundMessage: vi.fn().mockResolvedValue(undefined),
}));

const RUN_INTEGRATION_TESTS = process.env.RUN_INTEGRATION_TESTS;
const REQUEST_ID = "assistant-request";
const COLLEAGUE = "dana@example.com";
const SUBJECT = "Launch date";
const REQUEST_TEXT = "Can you confirm the launch date by Thursday?";
const ASSISTANT_TEXT = "I will remind you on Thursday if Dana has not replied.";

const PROVIDERS = [
  {
    name: "Gmail",
    setUp: async (userEmail: string) => {
      const harness = await createGmailTestHarness({
        email: userEmail,
        messages: [
          {
            id: REQUEST_ID,
            message_id: "<assistant-request@example.com>",
            user_email: userEmail,
            from: userEmail,
            to: COLLEAGUE,
            cc: getFilebotEmail({ userEmail }),
            subject: SUBJECT,
            body_text: REQUEST_TEXT,
            label_ids: ["SENT"],
            internal_date: String(Date.now()),
          },
        ],
      });

      return {
        provider: harness.provider,
        threadId: harness.threadIds[REQUEST_ID],
        requestId: REQUEST_ID,
        close: () => harness.emulator.close(),
      };
    },
  },
  {
    name: "Outlook",
    setUp: async (userEmail: string) => {
      const now = new Date().toISOString();
      const threadId = "assistant-request-thread";
      const harness = await createOutlookTestHarness({
        email: userEmail,
        messages: [
          {
            conversation_id: threadId,
            internet_message_id: "<assistant-request@example.com>",
            user_email: userEmail,
            from: { address: userEmail },
            to_recipients: [{ address: COLLEAGUE }],
            cc_recipients: [{ address: getFilebotEmail({ userEmail }) }],
            subject: SUBJECT,
            body_content: REQUEST_TEXT,
            body_content_type: "text",
            parent_folder_id: "sentitems",
            is_read: true,
            received_date_time: now,
            sent_date_time: now,
          },
        ],
      });

      // The emulator assigns Graph message IDs itself.
      const [request] = await harness.provider.getThreadMessages(threadId);

      return {
        provider: harness.provider,
        threadId,
        requestId: request.id,
        close: async () => {
          harness.restoreFetch();
          await harness.emulator.close();
        },
      };
    },
  },
];

describe.skipIf(!RUN_INTEGRATION_TESTS)(
  "Email to the assistant address",
  { timeout: 30_000 },
  () => {
    const logger = createTestLogger();

    describe.each(PROVIDERS)("$name", ({ name, setUp }) => {
      const userEmail = `assistant-email-${name.toLowerCase()}@example.com`;
      let mailbox: Awaited<ReturnType<typeof setUp>>;

      beforeAll(async () => {
        mailbox = await setUp(userEmail);
      });

      beforeEach(() => {
        vi.clearAllMocks();
        prisma.chat.findUnique.mockResolvedValue(null);
        prisma.chat.upsert.mockResolvedValue({
          lastSeenRulesRevision: null,
          messages: [],
          compactions: [],
        } as never);
        prisma.chatMessage.create.mockResolvedValue({} as never);
        vi.mocked(aiProcessAssistantChat).mockImplementation(
          async () =>
            ({
              toUIMessageStream: ({
                originalMessages,
                generateMessageId,
              }: {
                originalMessages: never[];
                generateMessageId: () => string;
              }) =>
                createUIMessageStream({
                  originalMessages,
                  generateId: generateMessageId,
                  execute: ({ writer }) => {
                    writer.write({ type: "text-start", id: "reply" });
                    writer.write({
                      type: "text-delta",
                      id: "reply",
                      delta: ASSISTANT_TEXT,
                    });
                    writer.write({ type: "text-end", id: "reply" });
                  },
                }),
            }) as never,
        );
      });

      afterAll(async () => {
        await mailbox?.close();
      });

      test("answers a copied email in its thread, only to the user", async () => {
        const { provider, threadId, requestId } = mailbox;

        await runWebhook({ provider, userEmail, messageId: requestId });
        expect(processAssistantEmail).toHaveBeenCalledTimes(1);
        await vi.mocked(processAssistantEmail).mock.results[0]?.value;

        const thread = await provider.getThreadMessages(threadId);
        expect(thread).toHaveLength(2);
        expect(handleOutboundMessage).toHaveBeenCalledTimes(1);
        expect(runRules).not.toHaveBeenCalled();
        expect(aiProcessAssistantChat).toHaveBeenCalledTimes(1);
        expect(aiProcessAssistantChat).toHaveBeenCalledWith(
          expect.objectContaining({
            responseSurface: "email",
            emailRequest: expect.objectContaining({
              message: expect.objectContaining({ id: requestId }),
            }),
          }),
        );

        const reply = thread.find((message) => message.id !== requestId)!;
        expect(getAllRecipients(reply)).toEqual([userEmail]);
        expect(extractEmailAddress(reply.headers.from)).toBe(userEmail);
        expect(extractNameFromEmail(reply.headers.from)).toBe(
          "Inbox Zero Assistant",
        );
        expect(extractEmailAddress(reply.headers["reply-to"] ?? "")).toBe(
          getFilebotEmail({ userEmail }),
        );
        expect(reply.headers.subject).toBe(`Re: ${SUBJECT}`);
        expect(reply.textHtml).toContain(ASSISTANT_TEXT);
        expect(reply.textHtml).toContain(
          `/email-account-id/assistant?chatId=email-email-account-id-${threadId}`,
        );
      });

      test("does not answer its own reply", async () => {
        const { provider, threadId, requestId } = mailbox;
        const [reply] = (await provider.getThreadMessages(threadId)).filter(
          (message) => message.id !== requestId,
        );

        await runWebhook({ provider, userEmail, messageId: reply.id });

        expect(processAssistantEmail).not.toHaveBeenCalled();
        expect(handleOutboundMessage).not.toHaveBeenCalled();
        expect(runRules).not.toHaveBeenCalled();
      });
    });

    function runWebhook({
      provider,
      userEmail,
      messageId,
    }: {
      provider: EmailProvider;
      userEmail: string;
      messageId: string;
    }) {
      return processHistoryItem(
        { messageId },
        {
          provider,
          rules: [],
          hasAutomationRules: true,
          hasAiAccess: true,
          emailAccount: {
            ...getEmailAccount({ email: userEmail }),
            automationJobs: [],
            draftReplyConfidence: DraftReplyConfidence.ALL_EMAILS,
            autoCategorizeSenders: false,
            filingEnabled: false,
            filingPrompt: null,
            filingConfirmationSendEmail: false,
          },
          logger,
        },
      );
    }
  },
);

function getAllRecipients(message: ParsedMessage) {
  return extractEmailAddresses(
    [message.headers.to, message.headers.cc, message.headers.bcc]
      .filter(Boolean)
      .join(", "),
  );
}
