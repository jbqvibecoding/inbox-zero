import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";
import { AutomationJobRunStatus } from "@/generated/prisma/enums";
import { isActivePremium } from "@/utils/premium";
import { getUserPremium } from "@/utils/user/get";
import { enqueueAutomationJobRun } from "@/utils/automation-jobs/enqueue";
import {
  createRoutineAction,
  deleteRoutineAction,
  runRoutineNowAction,
  updateRoutineAction,
} from "@/utils/actions/routines";

vi.mock("@/utils/prisma");
vi.mock("@/utils/auth", () => ({
  auth: vi.fn(async () => ({
    user: { id: "user-1", email: "user@example.com" },
  })),
}));
vi.mock("@/utils/premium", () => ({
  isActivePremium: vi.fn(),
}));
vi.mock("@/utils/user/get", () => ({
  getUserPremium: vi.fn(),
}));
vi.mock("@/utils/automation-jobs/enqueue", () => ({
  enqueueAutomationJobRun: vi.fn(),
}));

const EMAIL_ACCOUNT_ID = "email-account-1";
// Wed Dec 16, 4:00 AM in Los Angeles
const NOW = new Date("2026-12-16T12:00:00Z");

const morningBriefing = {
  name: "Morning briefing",
  prompt: "What needs me today?",
  trigger: "schedule" as const,
  days: ["mon", "tue", "wed", "thu", "fri"] as const,
  time: "08:00",
  sendEmail: true,
  sendToChat: false,
};

const customerRecap = {
  ...morningBriefing,
  name: "Customer recap",
  prompt: "What do they want now?",
  trigger: "email" as const,
  // The dialog keeps the fields of the choice the user moved away from
  days: [],
  emailFrom: " jane@example.com, @acme.com ",
  emailSubject: "",
  emailCondition: "It's from a customer",
};

describe("routine actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.mocked(getUserPremium).mockResolvedValue({} as never);
    vi.mocked(isActivePremium).mockReturnValue(true);
    prisma.emailAccount.findUnique.mockResolvedValue({
      email: "user@example.com",
      timezone: "America/Los_Angeles",
      account: { userId: "user-1", provider: "google" },
    } as never);
    prisma.automationJob.count.mockResolvedValue(0);
    prisma.automationJob.create.mockResolvedValue({ id: "routine-1" } as never);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("creates a routine on the account's own clock", async () => {
    const result = await createRoutineAction(EMAIL_ACCOUNT_ID as never, {
      ...morningBriefing,
      days: [...morningBriefing.days],
    });

    expect(result?.serverError).toBeUndefined();
    expect(result?.data).toEqual({ id: "routine-1" });
    expect(prisma.automationJob.create).toHaveBeenCalledWith({
      data: {
        emailAccountId: EMAIL_ACCOUNT_ID,
        name: "Morning briefing",
        prompt: "What needs me today?",
        cronExpression: "0 8 * * 1-5",
        timezone: null,
        emailFrom: null,
        emailSubject: null,
        emailCondition: null,
        sendEmail: true,
        sendToChat: false,
        nextRunAt: new Date("2026-12-16T16:00:00Z"),
      },
      select: { id: true },
    });
  });

  it("creates a routine that starts on matching emails", async () => {
    const result = await createRoutineAction(
      EMAIL_ACCOUNT_ID as never,
      customerRecap,
    );

    expect(result?.data).toEqual({ id: "routine-1" });
    expect(prisma.automationJob.create).toHaveBeenCalledWith({
      data: {
        emailAccountId: EMAIL_ACCOUNT_ID,
        name: "Customer recap",
        prompt: "What do they want now?",
        cronExpression: null,
        timezone: null,
        nextRunAt: null,
        emailFrom: "jane@example.com, @acme.com",
        emailSubject: null,
        emailCondition: "It's from a customer",
        sendEmail: true,
        sendToChat: false,
      },
      select: { id: true },
    });
  });

  it.each([
    [
      "no condition at all",
      { emailFrom: "", emailCondition: " " },
      "Fill in at least one, so the routine doesn't run on every email.",
    ],
    [
      "a sender that is only a name",
      { emailFrom: "@acme.com, Jane" },
      "Use addresses or domains, such as jane@example.com, @acme.com.",
    ],
  ])("refuses an email routine with %s", async (_, fields, message) => {
    const result = await createRoutineAction(EMAIL_ACCOUNT_ID as never, {
      ...customerRecap,
      ...fields,
    });

    expect(result?.validationErrors?.fieldErrors.emailFrom).toEqual([message]);
    expect(prisma.automationJob.create).not.toHaveBeenCalled();
  });

  it("ignores what was typed for email when the routine runs on a schedule", async () => {
    await createRoutineAction(EMAIL_ACCOUNT_ID as never, {
      ...morningBriefing,
      days: [...morningBriefing.days],
      emailFrom: "Jane",
    });

    expect(prisma.automationJob.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          cronExpression: "0 8 * * 1-5",
          emailFrom: null,
        }),
      }),
    );
  });

  it("refuses an eleventh routine", async () => {
    prisma.automationJob.count.mockResolvedValue(10);

    const result = await createRoutineAction(EMAIL_ACCOUNT_ID as never, {
      ...morningBriefing,
      days: [...morningBriefing.days],
    });

    expect(result?.serverError).toBe("You can have up to 10 routines");
    expect(prisma.automationJob.create).not.toHaveBeenCalled();
  });

  it("requires premium to create or turn on a routine, but not to turn one off", async () => {
    vi.mocked(isActivePremium).mockReturnValue(false);
    prisma.automationJob.findFirst.mockResolvedValue(
      createExistingRoutine({ enabled: false }),
    );

    const create = await createRoutineAction(EMAIL_ACCOUNT_ID as never, {
      ...morningBriefing,
      days: [...morningBriefing.days],
    });
    const turnOn = await updateRoutineAction(EMAIL_ACCOUNT_ID as never, {
      id: "routine-1",
      enabled: true,
    });

    prisma.automationJob.findFirst.mockResolvedValue(
      createExistingRoutine({ enabled: true }),
    );
    const turnOff = await updateRoutineAction(EMAIL_ACCOUNT_ID as never, {
      id: "routine-1",
      enabled: false,
    });

    expect(create?.serverError).toBe("Premium is required for routines");
    expect(turnOn?.serverError).toBe("Premium is required for routines");
    expect(turnOff?.serverError).toBeUndefined();
    expect(prisma.automationJob.update).toHaveBeenCalledTimes(1);
    expect(prisma.automationJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ enabled: false }),
      }),
    );
  });

  it("only changes routines on the signed-in account", async () => {
    prisma.automationJob.findFirst.mockResolvedValue(null);

    const result = await updateRoutineAction(EMAIL_ACCOUNT_ID as never, {
      id: "someone-elses-routine",
      name: "Mine now",
    });

    expect(result?.serverError).toBe("Routine not found");
    expect(prisma.automationJob.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "someone-elses-routine",
          emailAccountId: EMAIL_ACCOUNT_ID,
        },
      }),
    );
    expect(prisma.automationJob.update).not.toHaveBeenCalled();
  });

  it("moves a check-in set up in UTC to the account's clock when its time changes", async () => {
    prisma.automationJob.findFirst.mockResolvedValue(
      createExistingRoutine({ cronExpression: "0 9 * * 1-5", timezone: "UTC" }),
    );

    await updateRoutineAction(EMAIL_ACCOUNT_ID as never, {
      id: "routine-1",
      name: "Renamed",
    });
    await updateRoutineAction(EMAIL_ACCOUNT_ID as never, {
      id: "routine-1",
      time: "10:00",
    });

    const [renamed, rescheduled] = prisma.automationJob.update.mock.calls.map(
      ([args]) => args.data,
    );
    expect(renamed).toMatchObject({
      name: "Renamed",
      cronExpression: "0 9 * * 1-5",
      timezone: "UTC",
    });
    expect(renamed).not.toHaveProperty("nextRunAt");
    expect(rescheduled).toMatchObject({
      cronExpression: "0 10 * * 1-5",
      timezone: null,
      nextRunAt: new Date("2026-12-16T18:00:00Z"),
    });
  });

  it("switches between a schedule and email, keeping only the fields of the new choice", async () => {
    prisma.automationJob.findFirst.mockResolvedValue(createExistingRoutine());
    await updateRoutineAction(EMAIL_ACCOUNT_ID as never, {
      id: "routine-1",
      trigger: "email",
      emailFrom: "@acme.com",
      emailSubject: "renewal",
      emailCondition: "",
    });

    prisma.automationJob.findFirst.mockResolvedValue(createEmailRoutine());
    await updateRoutineAction(EMAIL_ACCOUNT_ID as never, {
      id: "routine-1",
      trigger: "schedule",
      days: ["wed"],
      time: "08:00",
    });

    const [toEmail, toSchedule] = prisma.automationJob.update.mock.calls.map(
      ([args]) => args.data,
    );
    expect(toEmail).toMatchObject({
      cronExpression: null,
      nextRunAt: null,
      emailFrom: "@acme.com",
      emailSubject: "renewal",
      emailCondition: null,
    });
    expect(toSchedule).toMatchObject({
      cronExpression: "0 8 * * 3",
      nextRunAt: new Date("2026-12-16T16:00:00Z"),
      emailFrom: null,
      emailSubject: null,
      emailCondition: null,
    });
  });

  it("changes one condition of an email routine without touching the others", async () => {
    prisma.automationJob.findFirst.mockResolvedValue(createEmailRoutine());

    await updateRoutineAction(EMAIL_ACCOUNT_ID as never, {
      id: "routine-1",
      emailFrom: "",
      emailSubject: "renewal",
    });

    expect(prisma.automationJob.update.mock.calls[0][0].data).toMatchObject({
      cronExpression: null,
      emailFrom: null,
      emailSubject: "renewal",
      emailCondition: "It's from a customer",
    });
  });

  it("refuses to clear the last condition of an email routine", async () => {
    prisma.automationJob.findFirst.mockResolvedValue(createEmailRoutine());

    const result = await updateRoutineAction(EMAIL_ACCOUNT_ID as never, {
      id: "routine-1",
      emailFrom: "",
      emailCondition: "",
    });

    expect(result?.serverError).toBe(
      "Set a sender, a subject or a condition, so the routine doesn't run on every email",
    );
    expect(prisma.automationJob.update).not.toHaveBeenCalled();
  });

  it("turns an email routine off and on without giving it a run time", async () => {
    prisma.automationJob.findFirst.mockResolvedValue(
      createEmailRoutine({ enabled: false }),
    );

    await updateRoutineAction(EMAIL_ACCOUNT_ID as never, {
      id: "routine-1",
      enabled: true,
    });

    expect(prisma.automationJob.update.mock.calls[0][0].data).toMatchObject({
      enabled: true,
      cronExpression: null,
      nextRunAt: null,
      emailFrom: "@acme.com",
    });
  });

  it("renames the routine's chat with it, unless the user renamed the chat", async () => {
    prisma.automationJob.findFirst.mockResolvedValue(
      createExistingRoutine({ chatId: "thread-1" }),
    );

    await updateRoutineAction(EMAIL_ACCOUNT_ID as never, {
      id: "routine-1",
      name: "Daily briefing",
    });

    expect(prisma.chat.updateMany).toHaveBeenCalledWith({
      where: { id: "thread-1", name: "Morning briefing" },
      data: { name: "Daily briefing" },
    });
  });

  it("refuses to change or delete the organization's routines", async () => {
    prisma.automationJob.findFirst.mockResolvedValue(
      createExistingRoutine({ organizationRoutineId: "org-routine-1" }),
    );

    const updated = await updateRoutineAction(EMAIL_ACCOUNT_ID as never, {
      id: "routine-1",
      enabled: false,
    });
    const deleted = await deleteRoutineAction(EMAIL_ACCOUNT_ID as never, {
      id: "routine-1",
    });

    expect(updated?.serverError).toContain("managed by your organization");
    expect(deleted?.serverError).toContain("managed by your organization");
    expect(prisma.automationJob.update).not.toHaveBeenCalled();
    expect(prisma.automationJob.delete).not.toHaveBeenCalled();
  });

  it("queues a run now, but not while one is already in progress", async () => {
    prisma.automationJob.findFirst.mockResolvedValue({
      id: "routine-1",
      enabled: true,
      runs: [{ id: "run-in-progress" }],
    } as never);

    const blocked = await runRoutineNowAction(EMAIL_ACCOUNT_ID as never, {
      id: "routine-1",
    });

    prisma.automationJob.findFirst.mockResolvedValue({
      id: "routine-1",
      enabled: true,
      runs: [],
    } as never);
    prisma.automationJobRun.create.mockResolvedValue({ id: "run-2" } as never);

    const queued = await runRoutineNowAction(EMAIL_ACCOUNT_ID as never, {
      id: "routine-1",
    });

    expect(blocked?.serverError).toBe("This routine is already running");
    expect(queued?.serverError).toBeUndefined();
    expect(prisma.automationJobRun.create).toHaveBeenCalledTimes(1);
    expect(prisma.automationJobRun.create).toHaveBeenCalledWith({
      data: {
        automationJobId: "routine-1",
        status: AutomationJobRunStatus.PENDING,
        scheduledFor: NOW,
      },
      select: { id: true },
    });
    expect(enqueueAutomationJobRun).toHaveBeenCalledWith(
      expect.objectContaining({ automationJobRunId: "run-2" }),
    );
  });
});

function createEmailRoutine(overrides: { enabled?: boolean } = {}) {
  return createExistingRoutine({
    cronExpression: null,
    emailFrom: "@acme.com",
    emailCondition: "It's from a customer",
    ...overrides,
  });
}

function createExistingRoutine(
  overrides: Partial<{
    enabled: boolean;
    cronExpression: string | null;
    timezone: string | null;
    emailFrom: string;
    emailCondition: string;
    chatId: string | null;
    organizationRoutineId: string | null;
  }> = {},
) {
  return {
    id: "routine-1",
    name: "Morning briefing",
    enabled: true,
    cronExpression: "0 8 * * 1-5",
    timezone: null,
    emailFrom: null,
    emailSubject: null,
    emailCondition: null,
    chatId: null,
    organizationRoutineId: null,
    emailAccount: { timezone: "America/Los_Angeles" },
    ...overrides,
  } as never;
}
