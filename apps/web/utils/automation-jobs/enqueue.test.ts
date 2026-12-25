import { describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";
import { createTestLogger } from "@/__tests__/helpers";
import { AutomationJobRunStatus } from "@/generated/prisma/enums";
import { enqueueAutomationJobRun } from "@/utils/automation-jobs/enqueue";
import { enqueueBackgroundJob } from "@/utils/queue/dispatch";

vi.mock("@/utils/prisma");
vi.mock("@/utils/queue/dispatch", () => ({
  enqueueBackgroundJob: vi.fn(),
}));

describe("enqueueAutomationJobRun", () => {
  it("marks a run failed when it can't be queued, so it doesn't look like it's still running", async () => {
    vi.mocked(enqueueBackgroundJob).mockRejectedValue(
      new Error("Queue is down"),
    );

    await expect(
      enqueueAutomationJobRun({
        automationJobRunId: "run-1",
        logger: createTestLogger(),
      }),
    ).rejects.toThrow("Queue is down");

    expect(prisma.automationJobRun.update).toHaveBeenCalledExactlyOnceWith({
      where: { id: "run-1" },
      data: expect.objectContaining({
        status: AutomationJobRunStatus.FAILED,
        processedAt: expect.any(Date),
      }),
    });
  });
});
