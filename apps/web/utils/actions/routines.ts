"use server";

import { AutomationJobRunStatus } from "@/generated/prisma/enums";
import {
  createRoutineBody,
  routineIdBody,
  updateRoutineBody,
} from "@/utils/actions/routines.validation";
import { actionClient } from "@/utils/actions/safe-action";
import { getRoutineDestinations } from "@/utils/automation-jobs/deliver";
import { enqueueAutomationJobRun } from "@/utils/automation-jobs/enqueue";
import {
  assertCanUseRoutines,
  createRoutine,
  updateRoutine,
} from "@/utils/automation-jobs/routines";
import { ONE_HOUR_MS } from "@/utils/date";
import { SafeError } from "@/utils/error";
import prisma from "@/utils/prisma";

export const createRoutineAction = actionClient
  .metadata({ name: "createRoutine" })
  .inputSchema(createRoutineBody)
  .action(async ({ ctx: { emailAccountId, userId }, parsedInput }) => {
    const routine = await createRoutine({
      emailAccountId,
      userId,
      routine: parsedInput,
    });

    return { id: routine.id };
  });

export const updateRoutineAction = actionClient
  .metadata({ name: "updateRoutine" })
  .inputSchema(updateRoutineBody)
  .action(
    async ({
      ctx: { emailAccountId, userId },
      parsedInput: { id, ...changes },
    }) => {
      await updateRoutine({
        emailAccountId,
        userId,
        routineId: id,
        changes,
      });
    },
  );

export const deleteRoutineAction = actionClient
  .metadata({ name: "deleteRoutine" })
  .inputSchema(routineIdBody)
  .action(async ({ ctx: { emailAccountId }, parsedInput: { id } }) => {
    const { count } = await prisma.automationJob.deleteMany({
      where: { id, emailAccountId },
    });
    if (count === 0) throw new SafeError("Routine not found");
  });

export const runRoutineNowAction = actionClient
  .metadata({ name: "runRoutineNow" })
  .inputSchema(routineIdBody)
  .action(
    async ({
      ctx: { emailAccountId, userId, logger },
      parsedInput: { id },
    }) => {
      await assertCanUseRoutines(userId);

      const routine = await prisma.automationJob.findFirst({
        where: { id, emailAccountId },
        select: {
          id: true,
          enabled: true,
          sendEmail: true,
          sendToChat: true,
          // A run older than an hour is skipped as stale, so it can't block.
          runs: {
            where: {
              status: {
                in: [
                  AutomationJobRunStatus.PENDING,
                  AutomationJobRunStatus.RUNNING,
                ],
              },
              createdAt: { gte: new Date(Date.now() - ONE_HOUR_MS) },
            },
            select: { id: true },
            take: 1,
          },
        },
      });
      if (!routine) throw new SafeError("Routine not found");
      if (!routine.enabled) throw new SafeError("Turn the routine on first");
      if (routine.runs.length > 0) {
        throw new SafeError("This routine is already running");
      }

      const destinations = await getRoutineDestinations({
        routine,
        emailAccountId,
      });
      if (!destinations.email && destinations.chats.length === 0) {
        throw new SafeError(
          "Turn on Routines for a chat app, or send this routine by email",
        );
      }

      const run = await prisma.automationJobRun.create({
        data: {
          automationJobId: routine.id,
          status: AutomationJobRunStatus.PENDING,
          scheduledFor: new Date(),
        },
        select: { id: true },
      });

      await enqueueAutomationJobRun({ automationJobRunId: run.id, logger });
    },
  );
