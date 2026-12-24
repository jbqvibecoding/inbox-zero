import { ChatDateDivider } from "@/components/assistant-chat/ChatDateDivider";
import {
  type EmailMeta,
  EmailLookupProvider,
} from "@/components/assistant-chat/email-lookup-context";
import {
  InlineEmailCard,
  InlineEmailList,
} from "@/components/assistant-chat/inline-email-card";
import type { RoutineEmailRef } from "@/utils/ai/automation-jobs/routine-agent";
import type { RoutineRunData } from "@/utils/automation-jobs/thread";

// The text comes from a model that read untrusted emails, so it's shown as
// plain text: markdown could load a remote image that leaks what it read.
export function RoutineRun({ run }: { run: RoutineRunData }) {
  return (
    <div className="flex flex-col gap-3 py-2">
      <ChatDateDivider date={new Date(run.ranAt)} showTime />
      {run.triggerEmail ? <TriggerEmail email={run.triggerEmail} /> : null}
      <p className="text-sm">{run.headline}</p>
      {run.items.length > 0 ? (
        <InlineEmailList>
          {run.items.map(({ text, email }, index) =>
            email ? (
              <InlineEmailCard
                key={index}
                threadid={email.threadId}
                index={index + 1}
              >
                {text}
              </InlineEmailCard>
            ) : (
              <div
                key={index}
                className="flex gap-2 border-b border-border/40 py-3 pl-2 pr-3 text-sm last:border-b-0"
              >
                <span className="w-5 shrink-0 text-right text-xs leading-5 tabular-nums text-muted-foreground">
                  {index + 1}.
                </span>
                <span className="min-w-0 flex-1">{text}</span>
              </div>
            ),
          )}
        </InlineEmailList>
      ) : null}
    </div>
  );
}

export function getRoutineEmailMeta(email: RoutineEmailRef): EmailMeta | null {
  if (!email.from || !email.date) return null;

  return {
    messageId: email.messageId,
    from: email.from,
    subject: email.subject ?? "",
    snippet: "",
    date: email.date,
    externalUrl: email.externalUrl ?? undefined,
  };
}

// Has its own lookup because the chat's holds one email per thread, and every
// reply in a thread can start the routine again.
function TriggerEmail({ email }: { email: RoutineEmailRef }) {
  const meta = getRoutineEmailMeta(email);

  return (
    <EmailLookupProvider value={new Map(meta && [[email.threadId, meta]])}>
      <div className="overflow-hidden rounded-lg border bg-card shadow-sm">
        <InlineEmailCard threadid={email.threadId}>
          {email.subject || "(no subject)"}
        </InlineEmailCard>
      </div>
    </EmailLookupProvider>
  );
}
