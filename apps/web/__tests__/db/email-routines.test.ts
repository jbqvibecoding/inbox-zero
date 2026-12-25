import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { ONE_DAY_MS, ONE_HOUR_MS } from "@/utils/date";

vi.mock("server-only", () => ({}));
vi.mock("@/utils/automation-jobs/enqueue", () => ({
  enqueueAutomationJobRun: vi.fn(),
}));
vi.mock("@/utils/cron", () => ({ hasCronSecret: () => true }));

const RUN_DB_TESTS = process.env.RUN_DB_TESTS;

const EMAIL = "email-routines-db-test@example.com";
const NOW = new Date("2026-12-16T12:00:00Z");

describe.skipIf(!RUN_DB_TESTS)(
  "routines that start on email (real database)",
  { timeout: 30_000 },
  () => {
    let prisma: typeof import("@/utils/prisma").default;
    let emailRuns: typeof import("@/utils/automation-jobs/email-runs");
    let emailAccountId: string;
    let routineId: string;

    beforeAll(async () => {
      prisma = (await import("@/utils/prisma")).default;
      emailRuns = await import("@/utils/automation-jobs/email-runs");
    });

    beforeEach(async () => {
      vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
      await cleanup();
      emailAccountId = await seedPremiumEmailAccount();
      const routine = await prisma.automationJob.create({
        data: {
          emailAccountId,
          name: "Customer recap",
          emailFrom: "@acme.com",
        },
      });
      routineId = routine.id;
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    afterAll(async () => {
      await cleanup();
      await prisma.$disconnect();
    });

    test("runs once for an email that arrives in several webhooks", async () => {
      const runIds = await Promise.all(
        Array.from({ length: 5 }, () => startOn("message-1")),
      );

      expect(runIds.filter(Boolean)).toHaveLength(1);
      expect(await getRunMessageIds()).toEqual(["message-1"]);
    });

    test("stops at the limit, also when a burst of emails arrives at once", async () => {
      const runIds = await Promise.all(
        Array.from({ length: 30 }, (_, index) => startOn(`message-${index}`)),
      );

      expect(runIds.filter(Boolean)).toHaveLength(20);
      expect(await getRunMessageIds()).toHaveLength(20);
      expect(await startOn("one-more")).toBeNull();
    });

    test("frees a run 24 hours after it was used", async () => {
      await startOn("first");
      vi.setSystemTime(NOW.getTime() + ONE_HOUR_MS);
      for (let index = 1; index < 20; index++) {
        await startOn(`message-${index}`);
      }

      const limitEnds = await emailRuns.getEmailRunLimitEnds([routineId]);
      const limitEndsAt = limitEnds.get(routineId);
      expect(limitEndsAt).toEqual(new Date(NOW.getTime() + ONE_DAY_MS));
      expect(await startOn("too-early")).toBeNull();

      vi.setSystemTime(limitEndsAt!.getTime() + 1);
      expect(await emailRuns.getEmailRunLimitEnds([routineId])).toEqual(
        new Map(),
      );
      expect(await startOn("next-day")).toEqual(expect.any(String));
      expect(await startOn("right-after")).toBeNull();
    });

    test("doesn't count runs the user starts by hand", async () => {
      await prisma.automationJobRun.createMany({
        data: Array.from({ length: 20 }, (_, index) => ({
          automationJobId: routineId,
          scheduledFor: new Date(NOW.getTime() + index),
        })),
      });

      expect(await startOn("message-1")).toEqual(expect.any(String));
    });

    test("is never due, and keeps no run time when the timezone changes", async () => {
      const { GET } = await import("@/app/api/cron/automation-jobs/route");
      const { moveRoutinesToTimezone } = await import(
        "@/utils/automation-jobs/routines"
      );
      const scheduled = await prisma.automationJob.create({
        data: {
          emailAccountId,
          name: "Morning briefing",
          cronExpression: "0 8 * * *",
          nextRunAt: NOW,
        },
      });

      await GET(new NextRequest("http://localhost/api/cron/automation-jobs"), {
        params: Promise.resolve({}),
      });
      await moveRoutinesToTimezone({ emailAccountId, timezone: "Asia/Tokyo" });

      const runs = await prisma.automationJobRun.findMany({
        where: { automationJob: { emailAccountId } },
      });
      expect(runs.map((run) => run.automationJobId)).toEqual([scheduled.id]);
      const routines = await prisma.automationJob.findMany({
        where: { emailAccountId },
        // Not by creation time, which is the same for both on the frozen clock.
        orderBy: { name: "asc" },
        select: { name: true, nextRunAt: true },
      });
      expect(routines).toEqual([
        { name: "Customer recap", nextRunAt: null },
        // 8:00 AM in Tokyo
        {
          name: "Morning briefing",
          nextRunAt: new Date("2026-12-16T23:00:00Z"),
        },
      ]);
    });

    function startOn(messageId: string) {
      return emailRuns.createEmailRun({
        automationJobId: routineId,
        messageId,
      });
    }

    async function getRunMessageIds() {
      const runs = await prisma.automationJobRun.findMany({
        where: { automationJobId: routineId },
        select: { messageId: true },
      });
      return runs.map(({ messageId }) => messageId);
    }

    async function seedPremiumEmailAccount() {
      const user = await prisma.user.create({
        data: {
          email: EMAIL,
          premium: {
            create: {
              tier: "PROFESSIONAL_MONTHLY",
              stripeSubscriptionStatus: "active",
            },
          },
          accounts: {
            create: {
              provider: "google",
              providerAccountId: EMAIL,
              type: "oauth",
            },
          },
        },
        include: { accounts: true },
      });
      const emailAccount = await prisma.emailAccount.create({
        data: {
          email: EMAIL,
          userId: user.id,
          accountId: user.accounts[0].id,
          timezone: "America/Los_Angeles",
        },
      });
      return emailAccount.id;
    }

    async function cleanup() {
      await prisma.premium.deleteMany({
        where: { users: { some: { email: EMAIL } } },
      });
      await prisma.user.deleteMany({ where: { email: EMAIL } });
    }
  },
);
