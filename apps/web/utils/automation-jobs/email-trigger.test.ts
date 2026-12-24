import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";
import {
  createTestLogger,
  getEmailAccount,
  getMockMessage,
} from "@/__tests__/helpers";
import { AutomationJobRunStatus } from "@/generated/prisma/enums";
import { aiFindRoutinesForEmail } from "@/utils/ai/automation-jobs/match-email";
import {
  createEmailRun,
  getEmailRunLimitEnds,
} from "@/utils/automation-jobs/email-runs";
import { enqueueAutomationJobRun } from "@/utils/automation-jobs/enqueue";
import type { EmailProvider } from "@/utils/email/types";
import {
  type EmailRoutine,
  findLatestEmailForRoutine,
  startRoutinesForEmail,
} from "./email-trigger";

vi.mock("@/utils/prisma");
vi.mock("@/env", async (importOriginal) => {
  const { env } = await importOriginal<typeof import("@/env")>();
  return {
    env: { ...env, RESEND_FROM_EMAIL: "Inbox Zero <updates@inboxzero.test>" },
  };
});
vi.mock("@/utils/ai/automation-jobs/match-email", () => ({
  aiFindRoutinesForEmail: vi.fn(),
}));
vi.mock("@/utils/automation-jobs/email-runs", () => ({
  createEmailRun: vi.fn(),
  getEmailRunLimitEnds: vi.fn(),
}));
vi.mock("@/utils/automation-jobs/enqueue", () => ({
  enqueueAutomationJobRun: vi.fn(),
}));

const logger = createTestLogger();
const emailAccount = getEmailAccount({ email: "sam@example.com" });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getEmailRunLimitEnds).mockResolvedValue(new Map());
  vi.mocked(createEmailRun).mockImplementation(
    async ({ automationJobId }) => `run-of-${automationJobId}`,
  );
  vi.mocked(aiFindRoutinesForEmail).mockResolvedValue([]);
});

describe("startRoutinesForEmail", () => {
  it("starts each routine whose filled-in fields all match", async () => {
    await start(
      [
        createRoutine("from", { emailFrom: "ben@other.com, @acme.com" }),
        createRoutine("both", {
          emailFrom: "@acme.com",
          emailSubject: "renewal",
        }),
        createRoutine("wrong-subject", {
          emailFrom: "@acme.com",
          emailSubject: "invoice",
        }),
        createRoutine("wrong-sender", { emailFrom: "@other.com" }),
        createRoutine("nothing-filled-in"),
      ],
      { from: "Dana Lee <dana@acme.com>", subject: "Re: Contract RENEWAL" },
    );

    expect(getStartedRoutines()).toEqual(["from", "both"]);
    expect(createEmailRun).toHaveBeenCalledWith({
      automationJobId: "from",
      messageId: "message-1",
    });
    expect(enqueueAutomationJobRun).toHaveBeenCalledWith(
      expect.objectContaining({ automationJobRunId: "run-of-both" }),
    );
    expect(aiFindRoutinesForEmail).not.toHaveBeenCalled();
  });

  it.each([
    ["the user", "Sam <Sam@Example.com>"],
    ["Inbox Zero, such as a routine's own result", "updates@inboxzero.test"],
  ])("never starts on mail from %s", async (_sender, from) => {
    await start(
      [
        createRoutine("from", { emailFrom: "@example.com, @inboxzero.test" }),
        createRoutine("condition", { emailCondition: "Anything" }),
      ],
      { from },
    );

    expect(getStartedRoutines()).toEqual([]);
    expect(aiFindRoutinesForEmail).not.toHaveBeenCalled();
  });

  it("doesn't match the subject of an email that has none", async () => {
    // Gmail leaves the header out
    const message = getMockMessage({ from: "dana@acme.com" });
    message.headers.subject = undefined as unknown as string;
    message.subject = "";

    await startRoutinesForEmail({
      routines: [
        createRoutine("subject", { emailSubject: "undefined" }),
        createRoutine("from", { emailFrom: "@acme.com" }),
      ],
      message,
      emailAccount,
      logger,
    });

    expect(getStartedRoutines()).toEqual(["from"]);
  });

  it("asks AI once, only about routines whose other fields match", async () => {
    const customer = createRoutine("customer", {
      emailCondition: "It's from a customer",
    });
    const complaint = createRoutine("complaint", {
      emailFrom: "@acme.com",
      emailCondition: "It's a complaint",
    });
    vi.mocked(aiFindRoutinesForEmail).mockResolvedValue([customer]);

    await start(
      [
        customer,
        complaint,
        createRoutine("other-sender", {
          emailFrom: "@other.com",
          emailCondition: "It's a complaint",
        }),
        createRoutine("no-condition", { emailFrom: "@acme.com" }),
      ],
      { from: "dana@acme.com" },
    );

    expect(aiFindRoutinesForEmail).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ routines: [customer, complaint] }),
    );
    expect(getStartedRoutines().sort()).toEqual(["customer", "no-condition"]);
  });

  it("starts only the routines that need no AI when the AI check fails", async () => {
    vi.mocked(aiFindRoutinesForEmail).mockRejectedValue(
      new Error("Model overloaded"),
    );

    await start(
      [
        createRoutine("condition", { emailCondition: "It's from a customer" }),
        createRoutine("no-condition", { emailFrom: "@acme.com" }),
      ],
      { from: "dana@acme.com" },
    );

    expect(getStartedRoutines()).toEqual(["no-condition"]);
  });

  it("leaves out routines at their limit before asking AI", async () => {
    vi.mocked(getEmailRunLimitEnds).mockResolvedValue(
      new Map([["busy", new Date()]]),
    );

    await start([
      createRoutine("busy", { emailCondition: "It's from a customer" }),
    ]);

    expect(aiFindRoutinesForEmail).not.toHaveBeenCalled();
    expect(getStartedRoutines()).toEqual([]);
  });

  it("doesn't queue an email the routine already ran on", async () => {
    vi.mocked(createEmailRun).mockResolvedValue(null);

    await start([createRoutine("from", { emailFrom: "@acme.com" })]);

    expect(enqueueAutomationJobRun).not.toHaveBeenCalled();
  });

  it("marks a run failed when it can't be queued, and still starts the others", async () => {
    vi.mocked(enqueueAutomationJobRun).mockRejectedValueOnce(
      new Error("Queue is down"),
    );

    await start([
      createRoutine("first", { emailFrom: "@acme.com" }),
      createRoutine("second", { emailFrom: "@acme.com" }),
    ]);

    expect(prisma.automationJobRun.update).toHaveBeenCalledExactlyOnceWith({
      where: { id: "run-of-first" },
      data: expect.objectContaining({ status: AutomationJobRunStatus.FAILED }),
    });
    expect(enqueueAutomationJobRun).toHaveBeenCalledTimes(2);
  });
});

describe("findLatestEmailForRoutine", () => {
  it("finds the newest email that would have started the routine", async () => {
    const message = await findLatest(
      createRoutine("from", { emailFrom: "@acme.com, @example.com" }),
      [
        createMessage({ id: "older", from: "dana@acme.com", minute: 1 }),
        createMessage({ id: "newer", from: "dana@acme.com", minute: 2 }),
        createMessage({ id: "other", from: "ben@other.com", minute: 3 }),
        createMessage({ id: "own", from: "sam@example.com", minute: 4 }),
      ],
    );

    expect(message?.id).toBe("newer");
  });

  it("asks AI about one email at a time, and stops at the first match", async () => {
    const routine = createRoutine("condition", {
      emailCondition: "It's from a customer",
    });
    vi.mocked(aiFindRoutinesForEmail)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([routine]);

    const message = await findLatest(routine, createMessages(5));

    expect(message?.id).toBe("message-3");
    expect(aiFindRoutinesForEmail).toHaveBeenCalledTimes(2);
  });

  it("gives up after asking AI about 10 emails", async () => {
    const message = await findLatest(
      createRoutine("condition", { emailCondition: "It's from a customer" }),
      createMessages(20),
    );

    expect(message).toBeNull();
    expect(aiFindRoutinesForEmail).toHaveBeenCalledTimes(10);
  });
});

function start(
  routines: EmailRoutine[],
  message: { from?: string; subject?: string } = {},
) {
  return startRoutinesForEmail({
    routines,
    message: getMockMessage({
      id: "message-1",
      from: "dana@acme.com",
      ...message,
    }),
    emailAccount,
    logger,
  });
}

function getStartedRoutines() {
  return vi
    .mocked(createEmailRun)
    .mock.calls.map(([{ automationJobId }]) => automationJobId);
}

function findLatest(
  routine: EmailRoutine,
  inbox: ReturnType<typeof createMessage>[],
) {
  return findLatestEmailForRoutine({
    routine,
    emailProvider: {
      getInboxMessages: vi.fn().mockResolvedValue(inbox),
    } as unknown as EmailProvider,
    emailAccount,
    logger,
  });
}

function createRoutine(
  id: string,
  fields: Partial<EmailRoutine> = {},
): EmailRoutine {
  return {
    id,
    emailFrom: null,
    emailSubject: null,
    emailCondition: null,
    ...fields,
  };
}

function createMessages(count: number) {
  return Array.from({ length: count }, (_, index) =>
    createMessage({ id: `message-${index}`, minute: index }),
  );
}

function createMessage({
  id,
  from = "dana@acme.com",
  minute,
}: {
  id: string;
  from?: string;
  minute: number;
}) {
  return {
    ...getMockMessage({ id, from }),
    internalDate: String(Date.UTC(2026, 11, 16, 12, minute)),
  };
}
