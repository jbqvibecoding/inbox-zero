import {
  getNextAutomationJobRunAt,
  getRoutineTimezone,
} from "@/utils/automation-jobs/cron";
import {
  buildRoutineCron,
  parseRoutineCron,
  type RoutineDay,
} from "@/utils/automation-jobs/schedule";
import { SafeError } from "@/utils/error";
import { isActivePremium } from "@/utils/premium";
import prisma from "@/utils/prisma";
import { getAccountTimezone } from "@/utils/timezone";
import { getUserPremium } from "@/utils/user/get";

// Routines from the user's organization don't count.
export const MAX_ROUTINES = 10;

const MANAGED_BY_ORGANIZATION_ERROR =
  "This routine is managed by your organization. You can turn it on or off, but only an organization admin can change it.";

const NO_EMAIL_FILTER = {
  emailFrom: null,
  emailSubject: null,
  emailCondition: null,
};

export type RoutineFields = {
  name: string;
  prompt?: string | null;
  sendEmail: boolean;
  sendToChat: boolean;
};

export type RoutineSchedule = { days: RoutineDay[]; time: string };

type RoutineEmailFilter = {
  emailFrom?: string | null;
  emailSubject?: string | null;
  emailCondition?: string | null;
};

export async function canUseRoutines(userId: string) {
  return isActivePremium(await getUserPremium({ userId }));
}

export async function assertCanUseRoutines(userId: string) {
  if (!(await canUseRoutines(userId))) {
    throw new SafeError("Premium is required for routines");
  }
}

export async function createRoutine({
  emailAccountId,
  userId,
  routine,
}: {
  emailAccountId: string;
  userId: string;
  routine: RoutineFields &
    (
      | ({ trigger: "schedule" } & RoutineSchedule)
      | ({ trigger: "email" } & RoutineEmailFilter)
    );
}) {
  await assertCanUseRoutines(userId);

  const [routineCount, emailAccount] = await Promise.all([
    prisma.automationJob.count({
      where: { emailAccountId, organizationRoutineId: null },
    }),
    prisma.emailAccount.findUnique({
      where: { id: emailAccountId },
      select: { timezone: true },
    }),
  ]);
  if (!emailAccount) throw new SafeError("Email account not found");
  if (routineCount >= MAX_ROUTINES) {
    throw new SafeError(`You can have up to ${MAX_ROUTINES} routines`);
  }

  const cronExpression =
    routine.trigger === "schedule" ? buildRoutineCron(routine) : null;

  return prisma.automationJob.create({
    data: {
      emailAccountId,
      name: routine.name.trim(),
      prompt: normalizeRoutinePrompt(routine.prompt),
      cronExpression,
      timezone: null,
      ...(routine.trigger === "email"
        ? getEmailFilter(routine)
        : NO_EMAIL_FILTER),
      sendEmail: routine.sendEmail,
      sendToChat: routine.sendToChat,
      nextRunAt: cronExpression
        ? getNextAutomationJobRunAt({
            cronExpression,
            fromDate: new Date(),
            timezone: getRoutineTimezone({ timezone: null }, emailAccount),
          })
        : null,
    },
    select: { id: true },
  });
}

// Changes only the given fields: an empty email field is cleared. Premium is
// needed for any change that leaves the routine on, so a lapsed user can still
// turn routines off.
export async function updateRoutine({
  emailAccountId,
  userId,
  routineId,
  changes,
}: {
  emailAccountId: string;
  userId: string;
  routineId: string;
  changes: Partial<RoutineFields & RoutineSchedule> &
    RoutineEmailFilter & {
      enabled?: boolean;
      trigger?: "schedule" | "email";
    };
}) {
  const existing = await prisma.automationJob.findFirst({
    where: { id: routineId, emailAccountId },
    select: {
      id: true,
      name: true,
      enabled: true,
      cronExpression: true,
      timezone: true,
      emailFrom: true,
      emailSubject: true,
      emailCondition: true,
      chatId: true,
      organizationRoutineId: true,
      emailAccount: { select: { timezone: true } },
    },
  });
  if (!existing) throw new SafeError("Routine not found");
  if (existing.organizationRoutineId) {
    throw new SafeError(MANAGED_BY_ORGANIZATION_ERROR);
  }

  const enabled = changes.enabled ?? existing.enabled;
  if (enabled) await assertCanUseRoutines(userId);

  const trigger =
    changes.trigger ?? (existing.cronExpression ? "schedule" : "email");
  const startsOnEmail = trigger === "email";
  const cronExpression = startsOnEmail
    ? null
    : getUpdatedCron(existing.cronExpression, changes);
  const scheduleChanged = cronExpression !== existing.cronExpression;
  // A new schedule is set on the user's own clock, which also moves a
  // check-in that was set up in UTC.
  const timezone = scheduleChanged ? null : existing.timezone;
  const nextRunAt =
    enabled && cronExpression && (scheduleChanged || !existing.enabled)
      ? getNextAutomationJobRunAt({
          cronExpression,
          fromDate: new Date(),
          timezone: getRoutineTimezone({ timezone }, existing.emailAccount),
        })
      : undefined;

  await prisma.automationJob.update({
    where: { id: existing.id },
    data: {
      enabled,
      ...(changes.name !== undefined && { name: changes.name.trim() }),
      ...(changes.prompt !== undefined && {
        prompt: normalizeRoutinePrompt(changes.prompt),
      }),
      cronExpression,
      timezone,
      ...(startsOnEmail
        ? {
            ...getEmailFilter({
              emailFrom: changes.emailFrom ?? existing.emailFrom,
              emailSubject: changes.emailSubject ?? existing.emailSubject,
              emailCondition: changes.emailCondition ?? existing.emailCondition,
            }),
            nextRunAt: null,
          }
        : NO_EMAIL_FILTER),
      sendEmail: changes.sendEmail,
      sendToChat: changes.sendToChat,
      ...(nextRunAt && { nextRunAt }),
    },
  });

  // The routine's chat follows its name, unless the user named it themselves.
  const name = changes.name?.trim();
  if (existing.chatId && name && name !== existing.name) {
    await prisma.chat.updateMany({
      where: { id: existing.chatId, name: existing.name },
      data: { name },
    });
  }
}

export async function deleteRoutine({
  emailAccountId,
  routineId,
}: {
  emailAccountId: string;
  routineId: string;
}) {
  const routine = await prisma.automationJob.findFirst({
    where: { id: routineId, emailAccountId },
    select: { id: true, organizationRoutineId: true },
  });
  if (!routine) throw new SafeError("Routine not found");
  if (routine.organizationRoutineId) {
    throw new SafeError(MANAGED_BY_ORGANIZATION_ERROR);
  }

  await prisma.automationJob.delete({ where: { id: routine.id } });
}

// Routines follow the account's clock, so their next run moves with a new
// account timezone.
export async function moveRoutinesToTimezone({
  emailAccountId,
  timezone,
}: {
  emailAccountId: string;
  timezone: string;
}) {
  const routines = await prisma.automationJob.findMany({
    where: { emailAccountId, enabled: true, timezone: null },
    select: { id: true, cronExpression: true },
  });
  const fromDate = new Date();

  await Promise.all(
    routines.map(({ id, cronExpression }) => {
      // Starts on email, so it has no next run time.
      if (!cronExpression) return null;

      return prisma.automationJob.update({
        where: { id },
        data: {
          nextRunAt: getNextAutomationJobRunAt({
            cronExpression,
            fromDate,
            timezone: getAccountTimezone(timezone),
          }),
        },
      });
    }),
  );
}

export function normalizeRoutinePrompt(prompt: string | null | undefined) {
  return prompt?.trim() || null;
}

function getEmailFilter(fields: RoutineEmailFilter) {
  const filter = {
    emailFrom: fields.emailFrom?.trim() || null,
    emailSubject: fields.emailSubject?.trim() || null,
    emailCondition: fields.emailCondition?.trim() || null,
  };
  if (!filter.emailFrom && !filter.emailSubject && !filter.emailCondition) {
    throw new SafeError(
      "Set a sender, a subject or a condition, so the routine doesn't run on every email",
    );
  }

  return filter;
}

function getUpdatedCron(
  cronExpression: string | null,
  changes: Partial<RoutineSchedule>,
) {
  if (cronExpression && !changes.days && !changes.time) return cronExpression;

  const current = cronExpression ? parseRoutineCron(cronExpression) : null;
  const days = changes.days ?? current?.days;
  const time = changes.time ?? current?.time;
  if (!days || !time) {
    throw new SafeError("Set both the days and the time for this routine");
  }

  return buildRoutineCron({ days, time });
}
