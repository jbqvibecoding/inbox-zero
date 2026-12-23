import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";
import { createScopedLogger } from "@/utils/logger";

const { mockCallMcpTool } = vi.hoisted(() => ({ mockCallMcpTool: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/utils/prisma");
vi.mock("@/utils/mcp/call-tool", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/mcp/call-tool")>()),
  callMcpTool: mockCallMcpTool,
}));

import { McpToolOutcomeUnknownError } from "@/utils/mcp/call-tool";
import {
  createMeetingTasks,
  getMeetingTaskStatus,
} from "@/utils/meeting-recorder/create-tasks";

const logger = createScopedLogger("create-tasks-test");
const TEAM_ID = "team-1";

describe("createMeetingTasks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    prisma.meeting.findFirst.mockResolvedValue({
      eventTitle: "Weekly sync",
      // Still Sunday the 20th in New York
      startTime: new Date("2026-12-21T01:00:00.000Z"),
      summary: {
        overview: "The team planned the launch.",
        keyDecisions: [],
        actionItems: [
          { description: "Send the customer announcement", owner: "Alex" },
          { description: "Update the pricing page", owner: null },
          { description: "Book the venue", owner: null },
          { description: "Share the budget", owner: null },
        ],
        openQuestions: null,
        nextSteps: null,
      },
      emailAccount: { timezone: "America/New_York" },
    } as never);
    prisma.meetingTask.createMany.mockResolvedValue({ count: 1 });
    prisma.meetingTask.updateMany.mockResolvedValue({ count: 0 });
    mockCallMcpTool.mockResolvedValue([]);
  });

  it("creates the ticked items and says where they came from", async () => {
    mockCallMcpTool.mockResolvedValueOnce([
      {
        type: "text",
        text: JSON.stringify({
          id: "ENG-1",
          url: "https://linear.app/acme/issue/ENG-1",
        }),
      },
    ]);

    const results = await create([
      { index: 0, title: "Announce the launch" },
      { index: 1, title: "Update the pricing page" },
    ]);

    expect(results).toEqual([
      { index: 0, isCreated: true },
      { index: 1, isCreated: true },
    ]);
    expect(mockCallMcpTool.mock.calls.map(([call]) => call)).toEqual([
      {
        emailAccountId: "account-1",
        integration: "linear",
        toolName: "save_issue",
        args: {
          team: TEAM_ID,
          title: "Announce the launch",
          description:
            'From the meeting "Weekly sync" on Sun, Dec 20, 2026.\n\nOwner: Alex',
        },
      },
      expect.objectContaining({
        args: {
          team: TEAM_ID,
          title: "Update the pricing page",
          description: 'From the meeting "Weekly sync" on Sun, Dec 20, 2026.',
        },
      }),
    ]);
    expect(getSettledTask(0)).toEqual({
      status: "CREATED",
      url: "https://linear.app/acme/issue/ENG-1",
    });
    expect(getSettledTask(1)).toEqual({ status: "CREATED", url: null });
  });

  it("leaves an item alone that was already created or is being created", async () => {
    prisma.meetingTask.createMany.mockResolvedValue({ count: 0 });

    const results = await create([{ index: 0, title: "Announce the launch" }]);

    expect(results).toEqual([{ index: 0, isCreated: false }]);
    expect(mockCallMcpTool).not.toHaveBeenCalled();
  });

  it("lets an item be tried again after the app refused it", async () => {
    mockCallMcpTool.mockRejectedValue(new Error("Failed to call linear"));

    const results = await create([{ index: 0, title: "Announce the launch" }]);

    expect(results).toEqual([{ index: 0, isCreated: false }]);
    expect(prisma.meetingTask.deleteMany).toHaveBeenCalledWith({
      where: {
        meetingId: "meeting-1",
        actionItemIndex: 0,
        integrationName: "linear",
        status: "CREATING",
      },
    });
  });

  it("stops when the app doesn't answer, and remembers the task may exist", async () => {
    mockCallMcpTool.mockRejectedValue(
      new McpToolOutcomeUnknownError("Failed to call linear"),
    );

    const results = await create([
      { index: 0, title: "Announce the launch" },
      { index: 1, title: "Update the pricing page" },
      { index: 2, title: "Book the venue" },
      { index: 3, title: "Share the budget" },
    ]);

    expect(results.some(({ isCreated }) => isCreated)).toBe(false);
    // Three were already on their way; the fourth was never sent
    expect(mockCallMcpTool).toHaveBeenCalledTimes(3);
    expect(getSettledTask(0)).toEqual({ status: "UNKNOWN" });
    expect(getSettledTask(3)).toBeUndefined();
    expect(prisma.meetingTask.deleteMany).not.toHaveBeenCalled();
  });

  it("keeps the claim when the created task can't be saved", async () => {
    prisma.meetingTask.updateMany.mockRejectedValue(new Error("Database down"));

    await expect(
      create([{ index: 0, title: "Announce the launch" }]),
    ).rejects.toThrow("Database down");

    expect(mockCallMcpTool).toHaveBeenCalledOnce();
    expect(prisma.meetingTask.deleteMany).not.toHaveBeenCalled();
  });

  it("needs a team for Linear", async () => {
    await expect(
      create([{ index: 0, title: "Announce the launch" }], {
        destination: "",
      }),
    ).rejects.toThrow("Choose a team");
    expect(mockCallMcpTool).not.toHaveBeenCalled();
  });

  it("only reads the account's own meetings", async () => {
    prisma.meeting.findFirst.mockResolvedValue(null);

    await expect(
      create([{ index: 0, title: "Announce the launch" }]),
    ).rejects.toThrow("Meeting notes not found");
    expect(prisma.meeting.findFirst.mock.calls[0]?.[0]?.where).toEqual({
      id: "meeting-1",
      emailAccountId: "account-1",
    });
    expect(mockCallMcpTool).not.toHaveBeenCalled();
  });
});

describe("getMeetingTaskStatus", () => {
  it("treats a claim that was never settled as unknown", () => {
    const minutesAgo = (minutes: number) =>
      new Date(Date.now() - minutes * 60_000);

    expect(
      getMeetingTaskStatus({ status: "CREATING", updatedAt: minutesAgo(1) }),
    ).toBe("CREATING");
    expect(
      getMeetingTaskStatus({ status: "CREATING", updatedAt: minutesAgo(5) }),
    ).toBe("UNKNOWN");
    expect(
      getMeetingTaskStatus({ status: "CREATED", updatedAt: minutesAgo(5) }),
    ).toBe("CREATED");
  });
});

function create(
  items: { index: number; title: string }[],
  { destination = TEAM_ID }: { destination?: string } = {},
) {
  return createMeetingTasks({
    meetingId: "meeting-1",
    emailAccountId: "account-1",
    integration: "linear",
    destination,
    items,
    logger,
  });
}

function getSettledTask(index: number) {
  const call = prisma.meetingTask.updateMany.mock.calls.find(
    ([args]) =>
      args.where?.actionItemIndex === index && args.where.status === "CREATING",
  );
  return call?.[0].data;
}
