import memoize from "lodash/memoize";
import type { OrganizationRoutine, Prisma } from "@/generated/prisma/client";
import {
  getNextAutomationJobRunAt,
  getRoutineTimezone,
} from "@/utils/automation-jobs/cron";
import {
  assertCanUseRoutines,
  normalizeRoutinePrompt,
  type RoutineFields,
  type RoutineSchedule,
} from "@/utils/automation-jobs/routines";
import { buildRoutineCron } from "@/utils/automation-jobs/schedule";
import { SafeError } from "@/utils/error";
import prisma from "@/utils/prisma";
import { isDuplicateError } from "@/utils/prisma-helpers";
import { getAccountTimezone } from "@/utils/timezone";

export const MAX_ORGANIZATION_ROUTINES = 10;

type OrganizationRoutineFields = RoutineFields & RoutineSchedule;

export async function createOrganizationRoutine({
  organizationId,
  routine,
}: {
  organizationId: string;
  routine: OrganizationRoutineFields;
}) {
  const routineCount = await prisma.organizationRoutine.count({
    where: { organizationId },
  });
  if (routineCount >= MAX_ORGANIZATION_ROUTINES) {
    throw new SafeError(
      `An organization can have up to ${MAX_ORGANIZATION_ROUTINES} routines`,
    );
  }

  const organizationRoutine = await prisma.organizationRoutine
    .create({ data: { organizationId, ...getDefinition(routine) } })
    .catch(rethrowDuplicateNameError);

  await createMissingMemberCopies(organizationRoutine);

  return organizationRoutine;
}

export async function updateOrganizationRoutine({
  organizationId,
  organizationRoutineId,
  routine,
}: {
  organizationId: string;
  organizationRoutineId: string;
  routine: OrganizationRoutineFields;
}) {
  const existing = await prisma.organizationRoutine.findFirst({
    where: { id: organizationRoutineId, organizationId },
    select: { name: true },
  });
  if (!existing) throw new SafeError("Organization routine not found");

  const organizationRoutine = await prisma.organizationRoutine
    .update({
      where: { id: organizationRoutineId },
      data: getDefinition(routine),
    })
    .catch(rethrowDuplicateNameError);
  const { name, prompt, cronExpression, sendEmail, sendToChat } =
    organizationRoutine;

  // Only copies still on another schedule get a new run time, so a rename
  // doesn't skip a run that is due.
  await scheduleMemberCopies({
    organizationRoutine,
    where: { cronExpression: { not: cronExpression } },
    data: { cronExpression },
  });
  await prisma.automationJob.updateMany({
    where: { organizationRoutineId },
    data: { name, prompt, sendEmail, sendToChat },
  });
  await createMissingMemberCopies(organizationRoutine);

  // Each member's chat follows the name, unless they named it themselves.
  if (name !== existing.name) {
    await prisma.chat.updateMany({
      where: { name: existing.name, automationJob: { organizationRoutineId } },
      data: { name },
    });
  }
}

// Deleting the routine deletes every member's copy. Their chats stay.
export async function deleteOrganizationRoutine({
  organizationId,
  organizationRoutineId,
}: {
  organizationId: string;
  organizationRoutineId: string;
}) {
  const { count } = await prisma.organizationRoutine.deleteMany({
    where: { id: organizationRoutineId, organizationId },
  });
  if (count === 0) throw new SafeError("Organization routine not found");
}

export async function setOrganizationRoutineEnabled({
  organizationId,
  organizationRoutineId,
  enabled,
}: {
  organizationId: string;
  organizationRoutineId: string;
  enabled: boolean;
}) {
  const existing = await prisma.organizationRoutine.findFirst({
    where: { id: organizationRoutineId, organizationId },
    select: { id: true },
  });
  if (!existing) throw new SafeError("Organization routine not found");

  const organizationRoutine = await prisma.organizationRoutine.update({
    where: { id: organizationRoutineId },
    data: { enabled },
  });

  if (!enabled) {
    await prisma.automationJob.updateMany({
      where: { organizationRoutineId },
      data: { enabled: false },
    });
    return;
  }

  await scheduleMemberCopies({
    organizationRoutine,
    where: { enabled: false, organizationRoutineMemberEnabled: true },
    data: { enabled: true },
  });
  await createMissingMemberCopies(organizationRoutine);
}

export async function setMemberOrganizationRoutineEnabled({
  emailAccountId,
  userId,
  routineId,
  enabled,
}: {
  emailAccountId: string;
  userId: string;
  routineId: string;
  enabled: boolean;
}) {
  const routine = await prisma.automationJob.findFirst({
    where: { id: routineId, emailAccountId },
    select: {
      id: true,
      enabled: true,
      timezone: true,
      emailAccount: { select: { timezone: true } },
      organizationRoutine: { select: { enabled: true, cronExpression: true } },
    },
  });
  if (!routine?.organizationRoutine) {
    throw new SafeError("This routine is not managed by your organization.");
  }
  if (enabled) await assertCanUseRoutines(userId);

  const isOn = routine.organizationRoutine.enabled && enabled;

  await prisma.automationJob.update({
    where: { id: routine.id },
    data: {
      organizationRoutineMemberEnabled: enabled,
      enabled: isOn,
      ...(isOn &&
        !routine.enabled && {
          nextRunAt: getNextAutomationJobRunAt({
            cronExpression: routine.organizationRoutine.cronExpression,
            fromDate: new Date(),
            timezone: getRoutineTimezone(routine, routine.emailAccount),
          }),
        }),
    },
  });
}

export async function syncOrganizationRoutinesForNewMember({
  organizationId,
  emailAccountId,
}: {
  organizationId: string;
  emailAccountId: string;
}) {
  const organizationRoutines = await prisma.organizationRoutine.findMany({
    where: { organizationId },
  });

  for (const organizationRoutine of organizationRoutines) {
    await createMissingMemberCopies(organizationRoutine, { emailAccountId });
  }
}

// The routines' chats stay with the member. Their own routines have no
// organizationRoutine, so they never match.
export async function deleteMemberOrganizationRoutineCopies({
  emailAccountId,
  organizationId,
}: {
  emailAccountId: string;
  organizationId: string;
}) {
  await prisma.automationJob.deleteMany({
    where: { emailAccountId, organizationRoutine: { organizationId } },
  });
}

async function createMissingMemberCopies(
  organizationRoutine: OrganizationRoutine,
  { emailAccountId }: { emailAccountId?: string } = {},
) {
  const members = await prisma.member.findMany({
    where: {
      organizationId: organizationRoutine.organizationId,
      emailAccountId,
    },
    select: { emailAccount: { select: { id: true, timezone: true } } },
  });
  const { id, name, prompt, cronExpression, sendEmail, sendToChat, enabled } =
    organizationRoutine;
  const getNextRunAt = createNextRunAtLookup(cronExpression);

  await prisma.automationJob.createMany({
    data: members.map(({ emailAccount }) => ({
      emailAccountId: emailAccount.id,
      organizationRoutineId: id,
      organizationRoutineMemberEnabled: true,
      enabled,
      name,
      prompt,
      cronExpression,
      sendEmail,
      sendToChat,
      nextRunAt: getNextRunAt(emailAccount.timezone),
    })),
    skipDuplicates: true,
  });
}

// The same time on the clock is a different moment in each timezone, so the
// copies are updated one timezone at a time.
async function scheduleMemberCopies({
  organizationRoutine,
  where,
  data,
}: {
  organizationRoutine: OrganizationRoutine;
  where: Prisma.AutomationJobWhereInput;
  data: Prisma.AutomationJobUpdateManyMutationInput;
}) {
  const copies = {
    ...where,
    organizationRoutineId: organizationRoutine.id,
  } satisfies Prisma.AutomationJobWhereInput;
  const emailAccounts = await prisma.emailAccount.findMany({
    where: { automationJobs: { some: copies } },
    distinct: ["timezone"],
    select: { timezone: true },
  });
  const getNextRunAt = createNextRunAtLookup(
    organizationRoutine.cronExpression,
  );

  for (const { timezone } of emailAccounts) {
    await prisma.automationJob.updateMany({
      where: { ...copies, emailAccount: { timezone } },
      data: { ...data, nextRunAt: getNextRunAt(timezone) },
    });
  }
}

// Finding the next run steps through the calendar, so members who share a
// timezone share the answer.
function createNextRunAtLookup(cronExpression: string) {
  const fromDate = new Date();
  return memoize((timezone: string | null) =>
    getNextAutomationJobRunAt({
      cronExpression,
      fromDate,
      timezone: getAccountTimezone(timezone),
    }),
  );
}

function getDefinition(routine: OrganizationRoutineFields) {
  return {
    name: routine.name.trim(),
    prompt: normalizeRoutinePrompt(routine.prompt),
    cronExpression: buildRoutineCron(routine),
    sendEmail: routine.sendEmail,
    sendToChat: routine.sendToChat,
  };
}

function rethrowDuplicateNameError(error: unknown): never {
  if (isDuplicateError(error, "name")) {
    throw new SafeError(
      "An organization routine with this name already exists.",
    );
  }
  throw error;
}
