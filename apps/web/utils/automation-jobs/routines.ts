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
import { getUserPremium } from "@/utils/user/get";

export const MAX_ROUTINES = 10;

type RoutineFields = {
  name: string;
  prompt?: string | null;
  days: RoutineDay[];
  time: string;
  sendEmail: boolean;
  sendToChat: boolean;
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
  routine: RoutineFields;
}) {
  assertHasDelivery(routine);
  await assertCanUseRoutines(userId);

  const [routineCount, emailAccount] = await Promise.all([
    prisma.automationJob.count({ where: { emailAccountId } }),
    prisma.emailAccount.findUnique({
      where: { id: emailAccountId },
      select: { timezone: true },
    }),
  ]);
  if (!emailAccount) throw new SafeError("Email account not found");
  if (routineCount >= MAX_ROUTINES) {
    throw new SafeError(`You can have up to ${MAX_ROUTINES} routines`);
  }

  const cronExpression = buildRoutineCron(routine);

  return prisma.automationJob.create({
    data: {
      emailAccountId,
      name: routine.name.trim(),
      prompt: normalizePrompt(routine.prompt),
      cronExpression,
      timezone: null,
      sendEmail: routine.sendEmail,
      sendToChat: routine.sendToChat,
      nextRunAt: getNextAutomationJobRunAt({
        cronExpression,
        fromDate: new Date(),
        timezone: getRoutineTimezone({ timezone: null }, emailAccount),
      }),
    },
    select: { id: true },
  });
}

// Premium is needed for any change that leaves the routine on, so a lapsed
// user can still turn routines off.
export async function updateRoutine({
  emailAccountId,
  userId,
  routineId,
  changes,
}: {
  emailAccountId: string;
  userId: string;
  routineId: string;
  changes: Partial<RoutineFields> & { enabled?: boolean };
}) {
  const existing = await prisma.automationJob.findFirst({
    where: { id: routineId, emailAccountId },
    select: {
      id: true,
      enabled: true,
      cronExpression: true,
      timezone: true,
      sendEmail: true,
      sendToChat: true,
      emailAccount: { select: { timezone: true } },
    },
  });
  if (!existing) throw new SafeError("Routine not found");

  const enabled = changes.enabled ?? existing.enabled;
  if (enabled) await assertCanUseRoutines(userId);

  const delivery = {
    sendEmail: changes.sendEmail ?? existing.sendEmail,
    sendToChat: changes.sendToChat ?? existing.sendToChat,
  };
  assertHasDelivery(delivery);

  const cronExpression = getUpdatedCron(existing.cronExpression, changes);
  const scheduleChanged = cronExpression !== existing.cronExpression;
  // A new schedule is set on the user's own clock, which also moves a
  // check-in that was set up in UTC.
  const timezone = scheduleChanged ? null : existing.timezone;
  const nextRunAt =
    enabled && (scheduleChanged || !existing.enabled)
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
        prompt: normalizePrompt(changes.prompt),
      }),
      cronExpression,
      timezone,
      ...delivery,
      ...(nextRunAt && { nextRunAt }),
    },
  });
}

function getUpdatedCron(
  cronExpression: string,
  changes: { days?: RoutineDay[]; time?: string },
) {
  if (!changes.days && !changes.time) return cronExpression;

  const current = parseRoutineCron(cronExpression);
  const days = changes.days ?? current?.days;
  const time = changes.time ?? current?.time;
  if (!days || !time) {
    throw new SafeError("Set both the days and the time for this routine");
  }

  return buildRoutineCron({ days, time });
}

function assertHasDelivery(delivery: {
  sendEmail: boolean;
  sendToChat: boolean;
}) {
  if (!delivery.sendEmail && !delivery.sendToChat) {
    throw new SafeError("Choose email, chat apps, or both");
  }
}

function normalizePrompt(prompt: string | null | undefined) {
  return prompt?.trim() || null;
}
