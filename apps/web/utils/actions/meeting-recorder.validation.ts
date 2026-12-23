import { z } from "zod";
import { MeetingJoinRule } from "@/generated/prisma/enums";

export const updateMeetingRecorderSettingsBody = z.object({
  enabled: z.boolean().optional(),
  joinRule: z.nativeEnum(MeetingJoinRule).optional(),
  recapEmailEnabled: z.boolean().optional(),
  followUpDraftEnabled: z.boolean().optional(),
});

export type UpdateMeetingRecorderSettingsBody = z.infer<
  typeof updateMeetingRecorderSettingsBody
>;

// Only the event id is accepted. The event itself is re-read from the account's
// own calendars, so a caller cannot point the notetaker at a meeting they were
// never invited to or attach themselves to someone else's recording.
export const setMeetingJoinOverrideBody = z.object({
  calendarEventId: z.string(),
  join: z.boolean(),
});

export const deleteMeetingNotesBody = z.object({
  meetingId: z.string(),
});

// Todoist's limit for a task name
export const MAX_MEETING_TASK_TITLE_LENGTH = 500;

export const createMeetingTasksBody = z.object({
  meetingId: z.string(),
  integration: z.string(),
  destination: z.string(), // Such as a Linear team or Todoist project
  items: z
    .array(
      z.object({
        index: z.number().int().min(0), // In the summary's action items
        title: z
          .string()
          .transform((title) => title.replace(/\s+/g, " ").trim())
          .pipe(z.string().min(1).max(MAX_MEETING_TASK_TITLE_LENGTH)),
      }),
    )
    .min(1)
    .max(50),
});
