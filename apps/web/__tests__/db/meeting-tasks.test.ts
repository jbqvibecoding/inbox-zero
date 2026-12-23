import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { createTestLogger } from "@/__tests__/helpers";
import { MeetingTaskStatus } from "@/generated/prisma/enums";

vi.mock("server-only", () => ({}));

const { mockCallMcpTool } = vi.hoisted(() => ({ mockCallMcpTool: vi.fn() }));

vi.mock("@/utils/mcp/call-tool", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/mcp/call-tool")>()),
  callMcpTool: mockCallMcpTool,
}));

const RUN_DB_TESTS = process.env.RUN_DB_TESTS;

// What stops an action item from becoming two tasks is a unique key and
// conditional updates, which a mocked Prisma can't reproduce.
describe.skipIf(!RUN_DB_TESTS)(
  "meeting tasks (real database)",
  { timeout: 30_000 },
  () => {
    let prisma: typeof import("@/utils/prisma").default;
    let createMeetingTasks: typeof import("@/utils/meeting-recorder/create-tasks").createMeetingTasks;
    let McpToolOutcomeUnknownError: typeof import("@/utils/mcp/call-tool").McpToolOutcomeUnknownError;
    let emailAccountId: string;
    let meetingId: string;

    const email = "meeting-tasks-owner@example.com";

    beforeAll(async () => {
      prisma = (await import("@/utils/prisma")).default;
      ({ createMeetingTasks } = await import(
        "@/utils/meeting-recorder/create-tasks"
      ));
      ({ McpToolOutcomeUnknownError } = await import("@/utils/mcp/call-tool"));
    });

    beforeEach(async () => {
      mockCallMcpTool.mockReset();
      mockCallMcpTool.mockImplementation(async () => {
        // Widens the window in which a racing request could slip in
        await new Promise((resolve) => setTimeout(resolve, 25));
        return [
          { type: "text", text: '{"url":"https://linear.app/acme/issue/1"}' },
        ];
      });

      await prisma.user.deleteMany({ where: { email } });
      const user = await prisma.user.create({ data: { email } });
      const account = await prisma.account.create({
        data: {
          userId: user.id,
          type: "oidc",
          provider: "google",
          providerAccountId: `google-${email}`,
        },
      });
      const emailAccount = await prisma.emailAccount.create({
        data: { email, userId: user.id, accountId: account.id },
      });
      emailAccountId = emailAccount.id;

      const meeting = await prisma.meeting.create({
        data: {
          emailAccountId,
          calendarEventId: "event-1",
          eventTitle: "Weekly sync",
          startTime: new Date("2026-12-21T15:00:00Z"),
          endTime: new Date("2026-12-21T15:30:00Z"),
          attendees: [],
          summary: {
            overview: "The team planned the launch.",
            keyDecisions: [],
            actionItems: [{ description: "Announce the launch", owner: null }],
            openQuestions: null,
            nextSteps: null,
          },
        },
      });
      meetingId = meeting.id;
    });

    afterAll(async () => {
      await prisma.user.deleteMany({ where: { email } });
      await prisma.$disconnect();
    });

    test("creates an item once when two requests race", async () => {
      const results = await Promise.all([create(), create()]);

      expect(mockCallMcpTool).toHaveBeenCalledOnce();
      expect(results.filter(([task]) => task?.isCreated)).toHaveLength(1);
      await expect(getTasks()).resolves.toEqual([
        {
          status: MeetingTaskStatus.CREATED,
          url: "https://linear.app/acme/issue/1",
        },
      ]);

      await create();
      expect(mockCallMcpTool).toHaveBeenCalledOnce();
    });

    test("tries an item again once when the app hadn't answered", async () => {
      mockCallMcpTool.mockRejectedValueOnce(
        new McpToolOutcomeUnknownError("Timed out"),
      );
      await create();
      await expect(getTasks()).resolves.toEqual([
        { status: MeetingTaskStatus.UNKNOWN, url: null },
      ]);

      await Promise.all([create(), create()]);

      expect(mockCallMcpTool).toHaveBeenCalledTimes(2);
      await expect(getTasks()).resolves.toEqual([
        expect.objectContaining({ status: MeetingTaskStatus.CREATED }),
      ]);
    });

    test("tries an interrupted item again, but not one in progress", async () => {
      const task = await prisma.meetingTask.create({
        data: { meetingId, actionItemIndex: 0, integrationName: "linear" },
      });

      await create();
      expect(mockCallMcpTool).not.toHaveBeenCalled();

      await prisma.meetingTask.update({
        where: { id: task.id },
        data: { updatedAt: new Date(Date.now() - 10 * 60_000) },
      });
      await Promise.all([create(), create()]);
      expect(mockCallMcpTool).toHaveBeenCalledOnce();
    });

    test("forgets an item the app refused, so it can be sent again", async () => {
      mockCallMcpTool.mockRejectedValueOnce(new Error("Refused"));
      await create();
      await expect(getTasks()).resolves.toEqual([]);

      await create();
      await expect(getTasks()).resolves.toHaveLength(1);
    });

    test("one item can go to both apps", async () => {
      await create();
      await create("todoist");

      expect(mockCallMcpTool).toHaveBeenCalledTimes(2);
      await expect(getTasks()).resolves.toHaveLength(2);
    });

    function create(integration = "linear") {
      return createMeetingTasks({
        meetingId,
        emailAccountId,
        integration,
        destination: "team-1",
        items: [{ index: 0, title: "Announce the launch" }],
        logger: createTestLogger(),
      });
    }

    function getTasks() {
      return prisma.meetingTask.findMany({
        where: { meetingId },
        select: { status: true, url: true },
      });
    }
  },
);
