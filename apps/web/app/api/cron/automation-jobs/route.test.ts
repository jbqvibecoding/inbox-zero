import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";
import { enqueueBackgroundJob } from "@/utils/queue/dispatch";

vi.mock("@/utils/prisma");
vi.mock("@/env", () => ({
  env: { CRON_SECRET: "cron-secret" },
}));
vi.mock("@/utils/error", () => ({
  captureException: vi.fn(),
}));
vi.mock("@/utils/queue/dispatch", () => ({
  enqueueBackgroundJob: vi.fn(),
}));
vi.mock("@/utils/middleware", async () => {
  const { createWithErrorTestMiddleware } = await vi.importActual<
    typeof import("@/__tests__/helpers")
  >("@/__tests__/helpers");

  return createWithErrorTestMiddleware();
});

import { GET } from "./route";

describe("automation jobs cron route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.$transaction.mockImplementation((async (
      callback: (tx: typeof prisma) => unknown,
    ) => callback(prisma)) as never);
    prisma.automationJob.updateMany.mockResolvedValue({ count: 1 });
    prisma.automationJobRun.create.mockResolvedValue({ id: "run-1" } as never);
    vi.mocked(enqueueBackgroundJob).mockResolvedValue("qstash" as never);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("schedules the next run on the account's wall clock", async () => {
    // Wed Dec 16, 8:00 AM in Los Angeles
    vi.useFakeTimers({
      now: new Date("2026-12-16T16:00:30Z"),
      toFake: ["Date"],
    });
    prisma.automationJob.findMany.mockResolvedValue([
      createJob({
        cronExpression: "0 8 * * 1-5",
        nextRunAt: new Date("2026-12-16T16:00:00Z"),
        timezone: null,
      }),
    ] as never);

    const response = await callCron();

    await expect(response.json()).resolves.toMatchObject({ queued: 1 });
    expect(prisma.automationJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { nextRunAt: new Date("2026-12-17T16:00:00Z") },
      }),
    );
    expect(enqueueBackgroundJob).toHaveBeenCalledWith(
      expect.objectContaining({ body: { automationJobRunId: "run-1" } }),
    );
  });

  it("keeps a check-in that was set up in UTC on UTC", async () => {
    vi.useFakeTimers({
      now: new Date("2026-12-16T09:00:30Z"),
      toFake: ["Date"],
    });
    prisma.automationJob.findMany.mockResolvedValue([
      createJob({
        cronExpression: "0 9 * * *",
        nextRunAt: new Date("2026-12-16T09:00:00Z"),
        timezone: "UTC",
      }),
    ] as never);

    await callCron();

    expect(prisma.automationJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { nextRunAt: new Date("2026-12-17T09:00:00Z") },
      }),
    );
  });

  it("keeps going until nothing is due, so a large organization's members all get their run", async () => {
    const job = createJob({
      cronExpression: "0 8 * * 1-5",
      nextRunAt: new Date("2026-12-16T16:00:00Z"),
      timezone: null,
    });
    prisma.automationJob.findMany
      .mockResolvedValueOnce(new Array(100).fill(job) as never)
      .mockResolvedValueOnce(new Array(30).fill(job) as never);

    const response = await callCron();

    await expect(response.json()).resolves.toMatchObject({
      due: 130,
      queued: 130,
    });
  });

  it("stops when a full batch can't be claimed, instead of fetching it again", async () => {
    prisma.automationJob.updateMany.mockResolvedValue({ count: 0 });
    prisma.automationJob.findMany.mockResolvedValue(
      new Array(100).fill(
        createJob({
          cronExpression: "0 8 * * 1-5",
          nextRunAt: new Date("2026-12-16T16:00:00Z"),
          timezone: null,
        }),
      ) as never,
    );

    const response = await callCron();

    await expect(response.json()).resolves.toMatchObject({ skipped: 100 });
    expect(prisma.automationJob.findMany).toHaveBeenCalledTimes(1);
  });

  it("rejects requests without the cron secret", async () => {
    const response = await GET(
      new NextRequest("http://localhost:3000/api/cron/automation-jobs"),
      {} as never,
    );

    expect(response.status).toBe(401);
    expect(prisma.automationJob.findMany).not.toHaveBeenCalled();
  });
});

function callCron() {
  return GET(
    new NextRequest("http://localhost:3000/api/cron/automation-jobs", {
      headers: { authorization: "Bearer cron-secret" },
    }),
    {} as never,
  );
}

function createJob({
  cronExpression,
  nextRunAt,
  timezone,
}: {
  cronExpression: string;
  nextRunAt: Date;
  timezone: string | null;
}) {
  return {
    id: "automation-job-1",
    emailAccountId: "email-account-1",
    cronExpression,
    nextRunAt,
    timezone,
    emailAccount: { timezone: "America/Los_Angeles" },
  };
}
