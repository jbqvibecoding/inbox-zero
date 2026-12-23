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
  days: ["mon", "tue", "wed", "thu", "fri"] as const,
  time: "08:00",
  sendEmail: true,
  sendToChat: false,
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
        sendEmail: true,
        sendToChat: false,
        nextRunAt: new Date("2026-12-16T16:00:00Z"),
      },
      select: { id: true },
    });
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

function createExistingRoutine(
  overrides: Partial<{
    enabled: boolean;
    cronExpression: string;
    timezone: string | null;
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
    chatId: null,
    organizationRoutineId: null,
    emailAccount: { timezone: "America/Los_Angeles" },
    ...overrides,
  } as never;
}
