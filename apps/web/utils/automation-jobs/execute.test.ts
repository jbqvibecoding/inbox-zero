import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";
import { AutomationJobRunStatus } from "@/generated/prisma/enums";
import { createTestLogger } from "@/__tests__/helpers";
import { isActivePremium } from "@/utils/premium";
import { getUserPremium } from "@/utils/user/get";
import { createEmailProvider } from "@/utils/email/provider";
import { aiRunRoutine } from "@/utils/ai/automation-jobs/run-routine";
import { gatherRoutineContext } from "@/utils/automation-jobs/context";
import {
  deliverRoutine,
  getRoutineDestinations,
} from "@/utils/automation-jobs/deliver";
import { executeAutomationJobRun } from "@/utils/automation-jobs/execute";
import { saveRoutineResultToThread } from "@/utils/automation-jobs/thread";
import { SafeError } from "@/utils/error";

vi.mock("@/utils/prisma");
vi.mock("@/utils/premium", () => ({
  isActivePremium: vi.fn(),
}));
vi.mock("@/utils/user/get", () => ({
  getUserPremium: vi.fn(),
}));
vi.mock("@/utils/email/provider", () => ({
  createEmailProvider: vi.fn(),
}));
vi.mock("@/utils/automation-jobs/context", () => ({
  gatherRoutineContext: vi.fn(),
}));
vi.mock("@/utils/ai/automation-jobs/run-routine", () => ({
  aiRunRoutine: vi.fn(),
}));
vi.mock("@/utils/automation-jobs/deliver", () => ({
  getRoutineDestinations: vi.fn(),
  deliverRoutine: vi.fn(),
}));
vi.mock("@/utils/automation-jobs/thread", () => ({
  saveRoutineResultToThread: vi.fn(),
}));

const logger = createTestLogger();
const routineResult = { headline: "Nothing urgent.", items: [] };

describe("executeAutomationJobRun", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getUserPremium).mockResolvedValue({} as never);
    vi.mocked(isActivePremium).mockReturnValue(true);
    vi.mocked(createEmailProvider).mockResolvedValue({} as never);
    vi.mocked(getRoutineDestinations).mockResolvedValue({
      email: true,
      chats: [],
    });
    vi.mocked(gatherRoutineContext).mockResolvedValue({} as never);
    vi.mocked(aiRunRoutine).mockResolvedValue(routineResult);
    vi.mocked(deliverRoutine).mockResolvedValue("Morning briefing text");
    prisma.automationJobRun.updateMany.mockResolvedValue({ count: 1 });
    prisma.automationJobRun.findUnique.mockResolvedValue(createRun());
  });

  it("runs the routine and stores what it sent", async () => {
    const response = await runJob();

    expect(response.status).toBe(200);
    expect(aiRunRoutine).toHaveBeenCalledWith(
      expect.objectContaining({
        routine: expect.objectContaining({
          name: "Morning briefing",
          prompt: "What needs me today?",
        }),
        emailAccount: expect.objectContaining({ id: "email-account-1" }),
      }),
    );
    expect(deliverRoutine).toHaveBeenCalledWith(
      expect.objectContaining({
        destinations: { email: true, chats: [] },
        runId: "run-1",
        result: routineResult,
        emailAccount: {
          id: "email-account-1",
          email: "user@example.com",
          provider: "google",
          timezone: "America/Los_Angeles",
        },
      }),
    );
    expect(prisma.automationJobRun.update).toHaveBeenCalledWith({
      where: { id: "run-1" },
      data: expect.objectContaining({
        status: AutomationJobRunStatus.SENT,
        outboundMessage: "Morning briefing text",
        error: null,
      }),
    });
  });

  it("still runs when there is nowhere to send it, since the result goes to its chat", async () => {
    vi.mocked(getRoutineDestinations).mockResolvedValue({
      email: false,
      chats: [],
    });

    const response = await runJob();

    expect(response.status).toBe(200);
    expect(saveRoutineResultToThread).toHaveBeenCalledWith(
      expect.objectContaining({
        routine: expect.objectContaining({
          id: "automation-job-1",
          emailAccountId: "email-account-1",
        }),
        runId: "run-1",
        result: routineResult,
      }),
    );
    expect(prisma.automationJobRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: AutomationJobRunStatus.SENT }),
      }),
    );
  });

  it("skips the run when the owner is no longer premium", async () => {
    vi.mocked(isActivePremium).mockReturnValue(false);

    await runJob();

    expect(gatherRoutineContext).not.toHaveBeenCalled();
    expectRunUpdate({
      status: AutomationJobRunStatus.SKIPPED,
      error: "Premium is required for routines",
    });
  });

  it("skips the run when the email account has been disconnected", async () => {
    vi.mocked(createEmailProvider).mockRejectedValue(
      new SafeError("No refresh token"),
    );

    const response = await runJob();

    expect(response.status).toBe(200);
    expect(deliverRoutine).not.toHaveBeenCalled();
    expectRunUpdate({
      status: AutomationJobRunStatus.SKIPPED,
      error: "Email account needs to be reconnected",
    });
  });

  it("marks the run failed when nothing could be delivered, but keeps the result", async () => {
    vi.mocked(deliverRoutine).mockRejectedValue(
      new Error("Routine could not be delivered to any destination"),
    );

    const response = await runJob();

    expect(response.status).toBe(500);
    expect(saveRoutineResultToThread).toHaveBeenCalledTimes(1);
    expectRunUpdate({
      status: AutomationJobRunStatus.FAILED,
      error: "Routine could not be delivered to any destination",
    });
  });
});

function runJob() {
  return executeAutomationJobRun({ automationJobRunId: "run-1", logger });
}

function expectRunUpdate(data: {
  status: AutomationJobRunStatus;
  error: string;
}) {
  expect(prisma.automationJobRun.update).toHaveBeenCalledWith({
    where: { id: "run-1" },
    data: expect.objectContaining(data),
  });
}

function createRun() {
  return {
    id: "run-1",
    automationJobId: "automation-job-1",
    status: AutomationJobRunStatus.PENDING,
    scheduledFor: new Date(),
    createdAt: new Date(),
    automationJob: {
      id: "automation-job-1",
      name: "Morning briefing",
      emailAccountId: "email-account-1",
      enabled: true,
      prompt: "What needs me today?",
      sendEmail: false,
      sendToChat: true,
      emailAccount: {
        id: "email-account-1",
        userId: "user-1",
        email: "user@example.com",
        name: "User",
        about: null,
        timezone: "America/Los_Angeles",
        followUpAwaitingReplyDays: null,
        account: { provider: "google" },
        user: { aiProvider: null, aiModel: null, aiApiKey: null },
      },
    },
  } as never;
}
