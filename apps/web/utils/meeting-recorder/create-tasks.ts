import { MeetingTaskStatus } from "@/generated/prisma/enums";
import { parseMeetingSummary } from "@/utils/ai/meeting-recorder/summarize-meeting";
import { mapWithConcurrency } from "@/utils/async";
import { formatInUserTimezone } from "@/utils/date";
import { SafeError } from "@/utils/error";
import type { Logger } from "@/utils/logger";
import { callMcpTool, McpToolOutcomeUnknownError } from "@/utils/mcp/call-tool";
import {
  buildTaskArgs,
  getIntegrationActionSpec,
  getTaskDestinationArg,
  type IntegrationToolSpec,
} from "@/utils/mcp/tool-specs";
import prisma from "@/utils/prisma";

const CREATE_CONCURRENCY = 3;
// Connecting and creating can take a minute each, so an older claim was
// interrupted
const STALE_CLAIM_MS = 3 * 60_000;

type TaskKey = {
  meetingId: string;
  actionItemIndex: number;
  integrationName: string;
};

type TaskOutcome =
  | { status: "CREATED"; url: string | null }
  | { status: "UNKNOWN" } // The app may have created it
  | { status: "FAILED" };

/**
 * Creates tasks in a connected app from a meeting's action items. Each item is
 * claimed first, so a repeated request can't create the same task twice.
 */
export async function createMeetingTasks({
  meetingId,
  emailAccountId,
  integration,
  destination,
  items,
  logger,
}: {
  meetingId: string;
  emailAccountId: string;
  integration: string;
  destination: string;
  items: { index: number; title: string }[];
  logger: Logger;
}) {
  const spec = getIntegrationActionSpec({ integrationName: integration });
  if (!spec) throw new SafeError("Tasks can't be created in this app");

  const destinationArg = getTaskDestinationArg(spec);
  if (destinationArg?.required && !destination) {
    throw new SafeError(`Choose a ${destinationArg.label.toLowerCase()}`);
  }

  const meeting = await prisma.meeting.findFirst({
    where: { id: meetingId, emailAccountId },
    select: {
      eventTitle: true,
      startTime: true,
      summary: true,
      emailAccount: { select: { timezone: true } },
    },
  });
  const actionItems = parseMeetingSummary(meeting?.summary)?.actionItems;
  if (!meeting || !actionItems) throw new SafeError("Meeting notes not found");

  const date = formatInUserTimezone(
    meeting.startTime,
    meeting.emailAccount.timezone,
    "EEE, MMM d, yyyy",
  );
  const source = `From the meeting "${meeting.eventTitle}" on ${date}.`;
  let isAppAnswering = true;

  return mapWithConcurrency(
    items,
    CREATE_CONCURRENCY,
    async ({ index, title }) => {
      const actionItem = actionItems[index];
      const task = {
        meetingId,
        actionItemIndex: index,
        integrationName: spec.integration,
      };
      if (!actionItem || !isAppAnswering || !(await claimTask(task))) {
        return { index, isCreated: false };
      }

      const outcome = await createTask({
        spec,
        title,
        description: actionItem.owner
          ? `${source}\n\nOwner: ${actionItem.owner}`
          : source,
        destination,
        emailAccountId,
        logger,
      });
      if (outcome.status === "UNKNOWN") isAppAnswering = false;
      await settleTask(task, outcome);

      return { index, isCreated: outcome.status === "CREATED" };
    },
  );
}

/** An interrupted claim may have created the task before it stopped. */
export function getMeetingTaskStatus({
  status,
  updatedAt,
}: {
  status: MeetingTaskStatus;
  updatedAt: Date;
}) {
  return status === MeetingTaskStatus.CREATING && updatedAt < getStaleBefore()
    ? MeetingTaskStatus.UNKNOWN
    : status;
}

async function createTask({
  spec,
  title,
  description,
  destination,
  emailAccountId,
  logger,
}: {
  spec: IntegrationToolSpec;
  title: string;
  description: string;
  destination: string;
  emailAccountId: string;
  logger: Logger;
}): Promise<TaskOutcome> {
  try {
    const content = await callMcpTool({
      emailAccountId,
      integration: spec.integration,
      toolName: spec.tool,
      args: spec.buildPayload(
        buildTaskArgs({ spec, title, description, destination }),
      ),
    });
    return { status: "CREATED", url: spec.parseResult(content).url ?? null };
  } catch (error) {
    logger.error("Failed to create a meeting task", {
      error,
      integration: spec.integration,
    });
    return {
      status:
        error instanceof McpToolOutcomeUnknownError ? "UNKNOWN" : "FAILED",
    };
  }
}

async function claimTask(task: TaskKey) {
  const claimed = await prisma.meetingTask.createMany({
    data: [task],
    skipDuplicates: true,
  });
  if (claimed.count) return true;

  // The user was told to check the app before trying one of these again
  const reclaimed = await prisma.meetingTask.updateMany({
    where: {
      ...task,
      OR: [
        { status: MeetingTaskStatus.UNKNOWN },
        {
          status: MeetingTaskStatus.CREATING,
          updatedAt: { lt: getStaleBefore() },
        },
      ],
    },
    data: { status: MeetingTaskStatus.CREATING },
  });
  return reclaimed.count > 0;
}

async function settleTask(task: TaskKey, outcome: TaskOutcome) {
  const where = { ...task, status: MeetingTaskStatus.CREATING };

  if (outcome.status === "FAILED") {
    await prisma.meetingTask.deleteMany({ where });
  } else {
    await prisma.meetingTask.updateMany({ where, data: outcome });
  }
}

function getStaleBefore() {
  return new Date(Date.now() - STALE_CLAIM_MS);
}
