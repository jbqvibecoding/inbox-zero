import type { GetMeetingRecorderMeetingResponse } from "@/app/api/user/meeting-recorder/meetings/[meetingId]/route";
import { MutedText, TextLink } from "@/components/Typography";
import { MeetingTaskStatus } from "@/generated/prisma/enums";
import { findIntegration } from "@/utils/mcp/integrations";

export type MeetingTask =
  NonNullable<GetMeetingRecorderMeetingResponse>["tasks"][number];

/** What became of an action item that was sent to a connected app. */
export function MeetingTaskState({ task }: { task: MeetingTask }) {
  const appName =
    findIntegration(task.integrationName)?.displayName ?? task.integrationName;

  if (task.status === MeetingTaskStatus.CREATED && task.url) {
    return (
      <TextLink
        href={task.url}
        target="_blank"
        rel="noopener noreferrer"
        className="block w-fit text-xs"
      >
        Open in {appName}
      </TextLink>
    );
  }

  return (
    <MutedText className="text-xs">
      {getStateText(task.status, appName)}
    </MutedText>
  );
}

function getStateText(status: MeetingTaskStatus, appName: string) {
  switch (status) {
    case MeetingTaskStatus.CREATED:
      return `Added to ${appName}`;
    case MeetingTaskStatus.CREATING:
      return `Adding to ${appName}...`;
    case MeetingTaskStatus.UNKNOWN:
      return `${appName} didn't respond. Check there before adding this again.`;
  }
}
