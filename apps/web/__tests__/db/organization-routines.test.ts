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
import { ROUTINE_WEEKDAYS } from "@/utils/automation-jobs/schedule";

const { session } = vi.hoisted(() => ({ session: { userId: "" } }));

vi.mock("server-only", () => ({}));
vi.mock("@/utils/auth", () => ({
  auth: async () => ({
    user: { id: session.userId, email: "member@example.com" },
  }),
}));

const RUN_DB_TESTS = process.env.RUN_DB_TESTS;

const PREFIX = "organization-routines-db-test";
// Wed Dec 16, 4:00 AM in Los Angeles and 9:00 PM in Tokyo
const NOW = new Date("2026-12-16T12:00:00Z");

const morningBriefing = {
  name: "Morning briefing",
  prompt: "What needs me today?",
  days: ROUTINE_WEEKDAYS,
  time: "08:00",
  sendEmail: true,
  sendToChat: false,
};

describe.skipIf(!RUN_DB_TESTS)(
  "organization routines (real database)",
  { timeout: 30_000 },
  () => {
    let prisma: typeof import("@/utils/prisma").default;
    let routines: typeof import("@/utils/organizations/routines");
    let personalRoutines: typeof import("@/utils/automation-jobs/routines");
    let calendarActions: typeof import("@/utils/actions/calendar");
    let organizationId: string;
    let members: Awaited<ReturnType<typeof seedMembers>>;

    beforeAll(async () => {
      prisma = (await import("@/utils/prisma")).default;
      routines = await import("@/utils/organizations/routines");
      personalRoutines = await import("@/utils/automation-jobs/routines");
      calendarActions = await import("@/utils/actions/calendar");
    });

    beforeEach(async () => {
      vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
      await cleanup(prisma);
      const organization = await prisma.organization.create({
        data: { name: "Organization routines DB test", slug: PREFIX },
      });
      organizationId = organization.id;
      members = await seedMembers(prisma, organizationId);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    afterAll(async () => {
      await cleanup(prisma);
      await prisma.$disconnect();
    });

    test("runs at each member's own local time", async () => {
      await createMorningBriefing();

      expect(await getRoutine(members.losAngeles)).toMatchObject({
        name: "Morning briefing",
        prompt: "What needs me today?",
        enabled: true,
        sendEmail: true,
        sendToChat: false,
        nextRunAt: new Date("2026-12-16T16:00:00Z"),
      });
      expect((await getRoutine(members.tokyo))?.nextRunAt).toEqual(
        new Date("2026-12-16T23:00:00Z"),
      );
      expect((await getRoutine(members.withoutTimezone))?.nextRunAt).toEqual(
        new Date("2026-12-17T08:00:00Z"),
      );
    });

    test("moves with a member who changes timezone", async () => {
      await createMorningBriefing();

      await signInAs(members.withoutTimezone);
      const filled = await calendarActions.fillMissingTimezoneAction(
        members.withoutTimezone as never,
        { timezone: "Asia/Tokyo" },
      );
      await signInAs(members.losAngeles);
      const changed = await calendarActions.updateEmailAccountTimezoneAction(
        members.losAngeles as never,
        { timezone: "America/New_York" },
      );

      expect(filled?.data).toEqual({ updated: true });
      expect(changed?.serverError).toBeUndefined();
      expect((await getRoutine(members.withoutTimezone))?.nextRunAt).toEqual(
        new Date("2026-12-16T23:00:00Z"),
      );
      expect((await getRoutine(members.losAngeles))?.nextRunAt).toEqual(
        new Date("2026-12-16T13:00:00Z"),
      );
    });

    test("doesn't use up a member's own routines", async () => {
      await createMorningBriefing();
      for (let count = 0; count < 9; count++) {
        await seedOwnRoutine(members.tokyo);
      }

      await expect(createOwnRoutine(members.tokyo)).resolves.toBeDefined();
      await expect(createOwnRoutine(members.tokyo)).rejects.toThrow(
        "You can have up to 10 routines",
      );
    });

    test("an edit reaches every member and only reschedules when the time changed", async () => {
      const { id } = await createMorningBriefing();
      // A minute past 8:00 in Los Angeles, before that run is picked up
      vi.setSystemTime(new Date("2026-12-16T16:01:00Z"));

      await routines.updateOrganizationRoutine({
        organizationId,
        organizationRoutineId: id,
        routine: { ...morningBriefing, name: "Daily brief", sendToChat: true },
      });
      const renamed = await getRoutine(members.losAngeles);

      await routines.updateOrganizationRoutine({
        organizationId,
        organizationRoutineId: id,
        routine: { ...morningBriefing, name: "Daily brief", time: "09:30" },
      });

      expect(renamed).toMatchObject({
        name: "Daily brief",
        sendToChat: true,
        nextRunAt: new Date("2026-12-16T16:00:00Z"),
      });
      expect(await getRoutine(members.losAngeles)).toMatchObject({
        sendToChat: false,
        nextRunAt: new Date("2026-12-16T17:30:00Z"),
      });
      expect((await getRoutine(members.tokyo))?.nextRunAt).toEqual(
        new Date("2026-12-17T00:30:00Z"),
      );
    });

    test("a member's choice survives the organization turning the routine off and on", async () => {
      const { id } = await createMorningBriefing();
      await setForMember(members.tokyo, false);

      await setForOrganization(id, false);
      const whileOff = await Promise.all([
        getRoutine(members.losAngeles),
        getRoutine(members.tokyo),
      ]);
      vi.setSystemTime(new Date("2026-12-18T12:00:00Z"));
      await setForOrganization(id, true);

      expect(whileOff.map((routine) => routine?.enabled)).toEqual([
        false,
        false,
      ]);
      // The runs missed while it was off are not caught up.
      expect(await getRoutine(members.losAngeles)).toMatchObject({
        enabled: true,
        nextRunAt: new Date("2026-12-18T16:00:00Z"),
      });
      expect((await getRoutine(members.tokyo))?.enabled).toBe(false);
    });

    test("a member can't turn on a routine the organization turned off", async () => {
      const { id } = await createMorningBriefing();
      await setForMember(members.losAngeles, false);
      await setForOrganization(id, false);

      await setForMember(members.losAngeles, true);
      const whileOff = await getRoutine(members.losAngeles);
      await setForOrganization(id, true);

      expect(whileOff?.enabled).toBe(false);
      expect((await getRoutine(members.losAngeles))?.enabled).toBe(true);
    });

    test("a new member gets each routine once, even if they are added twice at the same time", async () => {
      await createMorningBriefing();
      const { id } = await routines.createOrganizationRoutine({
        organizationId,
        routine: { ...morningBriefing, name: "Weekly follow-ups" },
      });
      await setForOrganization(id, false);
      const emailAccountId = await seedMember(prisma, {
        organizationId,
        name: "new",
        timezone: "Asia/Tokyo",
      });

      await Promise.all(
        [1, 2].map(() =>
          routines.syncOrganizationRoutinesForNewMember({
            organizationId,
            emailAccountId,
          }),
        ),
      );

      const copies = await prisma.automationJob.findMany({
        where: { emailAccountId },
        orderBy: { name: "asc" },
      });
      expect(copies).toEqual([
        expect.objectContaining({
          name: "Morning briefing",
          enabled: true,
          nextRunAt: new Date("2026-12-16T23:00:00Z"),
        }),
        expect.objectContaining({ name: "Weekly follow-ups", enabled: false }),
      ]);
    });

    test("removing a member or the routine leaves their own routines and the chats", async () => {
      const { id } = await createMorningBriefing();
      const own = await seedOwnRoutine(members.losAngeles);
      const chat = await giveRoutineAChat(members.losAngeles);

      await routines.deleteMemberOrganizationRoutineCopies({
        emailAccountId: members.losAngeles,
        organizationId,
      });

      expect(
        await prisma.automationJob.findMany({
          where: { emailAccountId: members.losAngeles },
          select: { id: true },
        }),
      ).toEqual([{ id: own.id }]);
      expect(await getRoutine(members.tokyo)).not.toBeNull();

      const otherChat = await giveRoutineAChat(members.tokyo);
      await routines.deleteOrganizationRoutine({
        organizationId,
        organizationRoutineId: id,
      });

      expect(await getRoutine(members.tokyo)).toBeNull();
      expect(
        await prisma.chat.count({
          where: { id: { in: [chat.id, otherChat.id] }, deletedAt: null },
        }),
      ).toBe(2);
    });

    test("renaming the routine renames members' chats, except one they named themselves", async () => {
      const { id } = await createMorningBriefing();
      const chat = await giveRoutineAChat(members.losAngeles);
      const renamedChat = await giveRoutineAChat(members.tokyo, "My mornings");

      await routines.updateOrganizationRoutine({
        organizationId,
        organizationRoutineId: id,
        routine: { ...morningBriefing, name: "Daily brief" },
      });

      const names = await prisma.chat.findMany({
        where: { id: { in: [chat.id, renamedChat.id] } },
        orderBy: { name: "asc" },
        select: { name: true },
      });
      expect(names).toEqual([{ name: "Daily brief" }, { name: "My mornings" }]);
    });

    test("routine names are unique within an organization, not across them", async () => {
      await createMorningBriefing();
      const other = await prisma.organization.create({
        data: { name: "Other", slug: `${PREFIX}-other` },
      });

      await expect(createMorningBriefing()).rejects.toThrow(
        "An organization routine with this name already exists.",
      );
      await expect(
        routines.createOrganizationRoutine({
          organizationId: other.id,
          routine: morningBriefing,
        }),
      ).resolves.toMatchObject({ name: "Morning briefing" });
    });

    function createMorningBriefing() {
      return routines.createOrganizationRoutine({
        organizationId,
        routine: morningBriefing,
      });
    }

    function setForOrganization(
      organizationRoutineId: string,
      enabled: boolean,
    ) {
      return routines.setOrganizationRoutineEnabled({
        organizationId,
        organizationRoutineId,
        enabled,
      });
    }

    async function setForMember(emailAccountId: string, enabled: boolean) {
      const routine = await getRoutine(emailAccountId);
      if (!routine) throw new Error("Member has no copy of the routine");
      await routines.setMemberOrganizationRoutineEnabled({
        emailAccountId,
        userId: await getUserId(emailAccountId),
        routineId: routine.id,
        enabled,
      });
    }

    function getRoutine(emailAccountId: string) {
      return prisma.automationJob.findFirst({
        where: { emailAccountId, organizationRoutineId: { not: null } },
      });
    }

    async function getUserId(emailAccountId: string) {
      const { userId } = await prisma.emailAccount.findUniqueOrThrow({
        where: { id: emailAccountId },
        select: { userId: true },
      });
      return userId;
    }

    async function signInAs(emailAccountId: string) {
      session.userId = await getUserId(emailAccountId);
    }

    async function createOwnRoutine(emailAccountId: string) {
      return personalRoutines.createRoutine({
        emailAccountId,
        userId: await getUserId(emailAccountId),
        routine: { ...morningBriefing, name: "My own routine" },
      });
    }

    function seedOwnRoutine(emailAccountId: string) {
      return prisma.automationJob.create({
        data: {
          emailAccountId,
          name: "My own routine",
          cronExpression: "0 9 * * 1",
          nextRunAt: NOW,
        },
      });
    }

    async function giveRoutineAChat(
      emailAccountId: string,
      name = "Morning briefing",
    ) {
      const routine = await getRoutine(emailAccountId);
      const chat = await prisma.chat.create({ data: { emailAccountId, name } });
      await prisma.automationJob.update({
        where: { id: routine?.id },
        data: { chatId: chat.id },
      });
      return chat;
    }
  },
);

async function seedMembers(
  prisma: typeof import("@/utils/prisma").default,
  organizationId: string,
) {
  const [losAngeles, tokyo, withoutTimezone] = await Promise.all([
    seedMember(prisma, {
      organizationId,
      name: "la",
      timezone: "America/Los_Angeles",
    }),
    seedMember(prisma, {
      organizationId,
      name: "tokyo",
      timezone: "Asia/Tokyo",
    }),
    seedMember(prisma, { organizationId, name: "none", timezone: null }),
  ]);
  return { losAngeles, tokyo, withoutTimezone };
}

async function seedMember(
  prisma: typeof import("@/utils/prisma").default,
  {
    organizationId,
    name,
    timezone,
  }: { organizationId: string; name: string; timezone: string | null },
) {
  const email = `${PREFIX}-${name}@example.com`;
  const user = await prisma.user.create({
    data: {
      email,
      premium: {
        create: {
          tier: "PROFESSIONAL_MONTHLY",
          stripeSubscriptionStatus: "active",
        },
      },
    },
  });
  const account = await prisma.account.create({
    data: {
      userId: user.id,
      provider: "google",
      providerAccountId: email,
      type: "oauth",
    },
  });
  const emailAccount = await prisma.emailAccount.create({
    data: { userId: user.id, accountId: account.id, email, timezone },
  });
  await prisma.member.create({
    data: { organizationId, emailAccountId: emailAccount.id },
  });
  return emailAccount.id;
}

async function cleanup(prisma: typeof import("@/utils/prisma").default) {
  await prisma.organization.deleteMany({
    where: { slug: { startsWith: PREFIX } },
  });
  const users = { email: { startsWith: `${PREFIX}-` } };
  await prisma.premium.deleteMany({ where: { users: { some: users } } });
  await prisma.user.deleteMany({ where: users });
}
