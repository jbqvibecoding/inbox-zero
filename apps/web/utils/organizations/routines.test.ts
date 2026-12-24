import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";
import { ROUTINE_WEEKDAYS } from "@/utils/automation-jobs/schedule";
import {
  createOrganizationRoutine,
  setMemberOrganizationRoutineEnabled,
} from "@/utils/organizations/routines";
import { isActivePremium } from "@/utils/premium";

vi.mock("@/utils/prisma");
vi.mock("@/utils/premium", () => ({
  isActivePremium: vi.fn(),
}));
vi.mock("@/utils/user/get", () => ({
  getUserPremium: vi.fn(),
}));

// Wed Dec 16, 4:00 AM in Los Angeles and 9:00 PM in Tokyo
const NOW = new Date("2026-12-16T12:00:00Z");

// How edits, joins and removals change the stored copies is tested against a
// real database in __tests__/db/organization-routines.test.ts.
describe("organization routines", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.mocked(isActivePremium).mockReturnValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives every member a copy that runs at their own local time", async () => {
    prisma.organizationRoutine.count.mockResolvedValue(0);
    prisma.organizationRoutine.create.mockImplementation((({
      data,
    }: {
      data: object;
    }) =>
      Promise.resolve({
        id: "org-routine-1",
        enabled: true,
        ...data,
      })) as never);
    prisma.member.findMany.mockResolvedValue([
      { emailAccount: { id: "la", timezone: "America/Los_Angeles" } },
      { emailAccount: { id: "tokyo", timezone: "Asia/Tokyo" } },
      { emailAccount: { id: "unknown", timezone: null } },
    ] as never);

    await createOrganizationRoutine({
      organizationId: "org-1",
      routine: {
        name: "Morning briefing",
        days: ROUTINE_WEEKDAYS,
        time: "08:00",
        sendEmail: true,
        sendToChat: false,
      },
    });

    const { data } = prisma.automationJob.createMany.mock.calls[0]?.[0] ?? {};
    expect(
      [data ?? []].flat().map((copy) => [copy.emailAccountId, copy.nextRunAt]),
    ).toEqual([
      ["la", new Date("2026-12-16T16:00:00Z")],
      ["tokyo", new Date("2026-12-16T23:00:00Z")],
      ["unknown", new Date("2026-12-17T08:00:00Z")],
    ]);
  });

  it("keeps a member's opt-in off the clock while the organization has the routine off", async () => {
    mockMemberCopy({ organizationEnabled: false });

    await setMemberOrganizationRoutineEnabled({ ...member, enabled: true });

    expect(prisma.automationJob.update).toHaveBeenCalledWith({
      where: { id: "routine-1" },
      data: { organizationRoutineMemberEnabled: true, enabled: false },
    });
  });

  it("lets a member without a paid plan turn a routine off, but not on", async () => {
    vi.mocked(isActivePremium).mockReturnValue(false);
    mockMemberCopy({ organizationEnabled: true });

    await expect(
      setMemberOrganizationRoutineEnabled({ ...member, enabled: true }),
    ).rejects.toThrow("Premium is required for routines");
    await setMemberOrganizationRoutineEnabled({ ...member, enabled: false });

    expect(prisma.automationJob.update).toHaveBeenCalledOnce();
    expect(prisma.automationJob.update).toHaveBeenCalledWith({
      where: { id: "routine-1" },
      data: { organizationRoutineMemberEnabled: false, enabled: false },
    });
  });
});

const member = {
  emailAccountId: "la",
  userId: "user-1",
  routineId: "routine-1",
};

function mockMemberCopy({
  organizationEnabled,
}: {
  organizationEnabled: boolean;
}) {
  prisma.automationJob.findFirst.mockResolvedValue({
    id: "routine-1",
    enabled: organizationEnabled,
    timezone: null,
    emailAccount: { timezone: "America/Los_Angeles" },
    organizationRoutine: {
      enabled: organizationEnabled,
      cronExpression: "0 8 * * 1-5",
    },
  } as never);
}
