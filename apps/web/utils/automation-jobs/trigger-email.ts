import type { RoutineEmailRef } from "@/utils/ai/automation-jobs/routine-agent";
import { extractNameFromEmail } from "@/utils/email";
import { truncate } from "@/utils/string";

const MAX_SUBJECT_LENGTH = 200;

// The sender and subject on one line each, whatever the email's headers hold.
export function getTriggerEmailSummary({ from, subject }: RoutineEmailRef) {
  const sender = from ?? "";
  const subjectLine = (subject ?? "").replace(/\s+/g, " ").trim();

  return {
    from: extractNameFromEmail(sender) || sender,
    subject: truncate(subjectLine, MAX_SUBJECT_LENGTH) || "(no subject)",
  };
}
