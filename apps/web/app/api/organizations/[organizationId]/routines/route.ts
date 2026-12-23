import { NextResponse } from "next/server";
import {
  describeRoutineSchedule,
  parseRoutineCron,
} from "@/utils/automation-jobs/schedule";
import { withAuth } from "@/utils/middleware";
import { fetchAndCheckIsAdmin } from "@/utils/organizations/access";
import { MAX_ORGANIZATION_ROUTINES } from "@/utils/organizations/routines";
import prisma from "@/utils/prisma";

export type OrganizationRoutinesResponse = Awaited<
  ReturnType<typeof getOrganizationRoutines>
>;

export const GET = withAuth(
  "organizations/routines",
  async (request, { params }) => {
    const { userId } = request.auth;
    const { organizationId } = await params;

    await fetchAndCheckIsAdmin({ organizationId, userId });

    const result = await getOrganizationRoutines({ organizationId });

    return NextResponse.json(result);
  },
);

async function getOrganizationRoutines({
  organizationId,
}: {
  organizationId: string;
}) {
  const [routines, memberCount] = await Promise.all([
    prisma.organizationRoutine.findMany({
      where: { organizationId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        name: true,
        enabled: true,
        prompt: true,
        cronExpression: true,
        sendEmail: true,
        sendToChat: true,
        _count: {
          select: {
            memberRoutines: {
              where: { organizationRoutineMemberEnabled: true },
            },
          },
        },
      },
    }),
    prisma.member.count({ where: { organizationId } }),
  ]);

  return {
    memberCount,
    maxRoutines: MAX_ORGANIZATION_ROUTINES,
    routines: routines.map(({ _count, cronExpression, ...routine }) => ({
      ...routine,
      onForMembers: _count.memberRoutines,
      schedule: parseRoutineCron(cronExpression),
      scheduleDescription: describeRoutineSchedule({
        cronExpression,
        timezone: null,
      }),
    })),
  };
}
