import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";
import { saveRoutineResultToThread } from "./thread";

vi.mock("@/utils/prisma");

const now = new Date("2026-12-22T16:00:00Z");
const result = {
  headline: "Ana is waiting on the contract.",
  items: [
    { text: "Reply to Ana", email: null },
    { text: "Book travel", email: null },
  ],
};
const message = {
  id: "routine-run-run-1",
  role: "assistant",
  parts: [
    {
      type: "data-routineRun",
      data: {
        ...result,
        name: "Morning briefing",
        ranAt: "2026-12-22T16:00:00.000Z",
      },
    },
    {
      type: "text",
      text: "Ana is waiting on the contract.\n\n1. Reply to Ana\n2. Book travel",
    },
  ],
};

describe("saveRoutineResultToThread", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("adds the result to the routine's thread and marks it unread", async () => {
    prisma.chat.findFirst.mockResolvedValue({ id: "thread-1" } as never);

    await save();

    expect(prisma.chat.update).toHaveBeenCalledWith({
      where: { id: "thread-1" },
      data: { hasUnread: true, messages: { create: message } },
    });
    expect(prisma.chat.create).not.toHaveBeenCalled();
  });

  it("starts a thread for the first run, and again after the user deletes it", async () => {
    prisma.chat.findFirst.mockResolvedValue(null);

    await save();

    expect(prisma.chat.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { automationJob: { id: "routine-1" }, deletedAt: null },
      }),
    );
    expect(prisma.chat.create).toHaveBeenCalledWith({
      data: {
        emailAccountId: "account-1",
        name: "Morning briefing",
        hasUnread: true,
        automationJob: { connect: { id: "routine-1" } },
        messages: { create: message },
      },
    });
  });
});

function save() {
  return saveRoutineResultToThread({
    routine: {
      id: "routine-1",
      name: "Morning briefing",
      emailAccountId: "account-1",
    },
    runId: "run-1",
    result,
    now,
  });
}
