/**
 * Integration test: an email arrives → processHistoryItem → the routines it
 * matches start → the run gathers the email, its thread and the sender's history.
 *
 * Prisma and the model are mocked. Mail is read from the Gmail and Outlook
 * emulators.
 *
 * Usage:
 *   pnpm test-integration email-routines
 */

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
import { env } from "@/env";
import { DraftReplyConfidence } from "@/generated/prisma/enums";
import prisma from "@/utils/__mocks__/prisma";
import { gatherEmailRoutineContext } from "@/utils/automation-jobs/context";
import { createEmailRun } from "@/utils/automation-jobs/email-runs";
import { findLatestEmailForRoutine } from "@/utils/automation-jobs/email-trigger";
import { enqueueAutomationJobRun } from "@/utils/automation-jobs/enqueue";
import type { EmailProvider } from "@/utils/email/types";
import { processHistoryItem } from "@/utils/webhook/process-history-item";
import { createGmailTestHarness, createOutlookTestHarness } from "./helpers";

vi.mock("@/utils/prisma");
vi.mock("@/env", async (importOriginal) => {
  const { env } = await importOriginal<typeof import("@/env")>();
  return {
    env: { ...env, RESEND_FROM_EMAIL: "Inbox Zero <updates@inboxzero.test>" },
  };
});
vi.mock("@/utils/automation-jobs/email-runs", () => ({
  createEmailRun: vi.fn(async () => "run-1"),
  getEmailRunLimitEnds: vi.fn(async () => new Map()),
}));
vi.mock("@/utils/automation-jobs/enqueue", () => ({
  enqueueAutomationJobRun: vi.fn(),
}));
vi.mock("@/utils/calendar/event-provider", () => ({
  getConnectedCalendarConnections: vi.fn(async () => []),
}));
vi.mock("@/utils/reply-tracker/handle-outbound", () => ({
  handleOutboundMessage: vi.fn(),
}));

const RUN_INTEGRATION_TESTS = process.env.RUN_INTEGRATION_TESTS;

const CUSTOMER = { address: "dana@acme.com", name: "Dana Lee" };
const HOUR_MS = 60 * 60 * 1000;
const NOW = Date.now();

type SeedEmail = {
  subject: string;
  from: { address: string; name?: string } | "user";
  to?: string;
  folder: "inbox" | "sent";
  thread: string;
  body: string;
  hoursAgo: number;
};

const EMAILS = {
  kickoff: {
    subject: "Kickoff call",
    from: CUSTOMER,
    folder: "inbox",
    thread: "kickoff",
    body: "Thanks for the kickoff call. We agreed on 40 seats.",
    hoursAgo: 72,
  },
  offer: {
    subject: "Contract renewal",
    from: "user",
    to: CUSTOMER.address,
    folder: "sent",
    thread: "renewal",
    body: "Here is the renewal offer.",
    hoursAgo: 24,
  },
  renewal: {
    subject: "Re: Contract Renewal",
    from: CUSTOMER,
    folder: "inbox",
    thread: "renewal",
    body: "Can you add 10 seats before Friday?",
    hoursAgo: 3,
  },
  ownNote: {
    subject: "Renewal notes to self",
    from: "user",
    folder: "inbox",
    thread: "own-note",
    body: "Remember the renewal.",
    hoursAgo: 2,
  },
  result: {
    subject: "Customer recap · Contract renewal",
    from: { address: "updates@inboxzero.test", name: "Inbox Zero" },
    folder: "inbox",
    thread: "result",
    body: "Dana wants 10 more seats before Friday.",
    hoursAgo: 1,
  },
} satisfies Record<string, SeedEmail>;

type EmailKey = keyof typeof EMAILS;

const PROVIDERS = [
  { name: "Gmail", setUp: setUpGmail },
  { name: "Outlook", setUp: setUpOutlook },
];

describe.skipIf(!RUN_INTEGRATION_TESTS)(
  "Routines that start on email",
  { timeout: 30_000 },
  () => {
    const logger = createTestLogger();

    describe.each(PROVIDERS)("$name", ({ name, setUp }) => {
      const userEmail = `email-routines-${name.toLowerCase()}@example.com`;
      const emailAccount = getEmailAccount({ email: userEmail });
      const routine = {
        id: "renewals",
        emailFrom: "@acme.com, @example.com, @inboxzero.test",
        emailSubject: "renewal",
        emailCondition: null,
      };
      let mailbox: Awaited<ReturnType<typeof setUp>>;

      beforeAll(async () => {
        mailbox = await setUp(userEmail);
      });

      beforeEach(() => {
        vi.clearAllMocks();
        prisma.newsletter.findFirst.mockResolvedValue(null);
      });

      afterAll(async () => {
        await mailbox?.close();
      });

      test("starts on a matching email", async () => {
        await receive("renewal");

        expect(createEmailRun).toHaveBeenCalledExactlyOnceWith({
          automationJobId: "renewals",
          messageId: mailbox.ids.renewal,
        });
        expect(enqueueAutomationJobRun).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ automationJobRunId: "run-1" }),
        );
      });

      test.each<[string, EmailKey]>([
        ["another subject", "kickoff"],
        ["mail the user sent", "offer"],
        ["mail the user sent to themselves", "ownNote"],
        ["a routine's result", "result"],
      ])("doesn't start on %s", async (_description, key) => {
        await receive(key);

        expect(createEmailRun).not.toHaveBeenCalled();
      });

      test("tries the latest matching email when run by hand", async () => {
        const message = await findLatestEmailForRoutine({
          routine,
          emailProvider: mailbox.provider,
          emailAccount,
          logger,
        });

        expect(message?.id).toBe(mailbox.ids.renewal);
      });

      test("reads the email, its thread and what was said before", async () => {
        const { email, thread, senderHistory } =
          await gatherEmailRoutineContext({
            message: await mailbox.provider.getMessage(mailbox.ids.renewal),
            emailAccountId: emailAccount.id,
            emailProvider: mailbox.provider,
            logger,
          });

        expect(email).toMatchObject({
          messageId: mailbox.ids.renewal,
          subject: "Re: Contract Renewal",
          content: "Can you add 10 seats before Friday?",
        });
        expect(thread?.map(({ content }) => content)).toEqual([
          "Here is the renewal offer.",
        ]);
        expect(senderHistory?.map(({ content }) => content)).toEqual(
          // The Gmail emulator reads "from:x OR to:x" as "and".
          name === "Gmail"
            ? []
            : ["Thanks for the kickoff call. We agreed on 40 seats."],
        );
      });

      function receive(key: EmailKey) {
        return processHistoryItem(
          { messageId: mailbox.ids[key] },
          {
            provider: mailbox.provider,
            rules: [],
            hasAutomationRules: false,
            hasAiAccess: true,
            isNewMessage: true,
            emailAccount: {
              ...emailAccount,
              automationJobs: [routine],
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
    });
  },
);

type Mailbox = {
  provider: EmailProvider;
  ids: Record<EmailKey, string>;
  close: () => Promise<void>;
};

async function setUpGmail(userEmail: string): Promise<Mailbox> {
  const harness = await createGmailTestHarness({
    email: userEmail,
    messages: getSeedEmails(userEmail).map((email) => ({
      id: email.key,
      thread_id: email.thread,
      user_email: userEmail,
      from: `${email.from.name ?? ""} <${email.from.address}>`,
      to: email.to,
      subject: email.subject,
      body_text: email.body,
      label_ids: [email.folder === "sent" ? "SENT" : "INBOX"],
      internal_date: String(email.date.getTime()),
    })),
  });
  // Gmail's batch requests don't go through the harness's client.
  Object.assign(env, { GOOGLE_BASE_URL: harness.emulator.url });

  return {
    provider: harness.provider,
    ids: getIds((key) => key),
    close: () => harness.emulator.close(),
  };
}

async function setUpOutlook(userEmail: string): Promise<Mailbox> {
  const harness = await createOutlookTestHarness({
    email: userEmail,
    messages: getSeedEmails(userEmail).map((email) => ({
      conversation_id: email.thread,
      user_email: userEmail,
      from: email.from,
      to_recipients: [{ address: email.to }],
      subject: email.subject,
      body_content: email.body,
      body_content_type: "text",
      parent_folder_id: email.folder === "sent" ? "sentitems" : "inbox",
      is_read: true,
      received_date_time: email.date.toISOString(),
      sent_date_time: email.date.toISOString(),
    })),
  });

  // The emulator assigns Graph message IDs itself.
  const threads = await Promise.all(
    [...new Set(Object.values(EMAILS).map(({ thread }) => thread))].map(
      (thread) => harness.provider.getThreadMessages(thread),
    ),
  );
  const idsBySubject = new Map(
    threads.flat().map((message) => [message.headers.subject, message.id]),
  );

  return {
    provider: harness.provider,
    ids: getIds((key) => idsBySubject.get(EMAILS[key].subject) ?? ""),
    close: async () => {
      harness.restoreFetch();
      await harness.emulator.close();
    },
  };
}

function getSeedEmails(userEmail: string) {
  const user = { address: userEmail, name: undefined };

  return Object.entries<SeedEmail>(EMAILS).map(([key, email]) => ({
    ...email,
    key,
    from: email.from === "user" ? user : email.from,
    to: email.to ?? userEmail,
    date: new Date(NOW - email.hoursAgo * HOUR_MS),
  }));
}

function getIds(getId: (key: EmailKey) => string) {
  return Object.fromEntries(
    Object.keys(EMAILS).map((key) => [key, getId(key as EmailKey)]),
  ) as Record<EmailKey, string>;
}
