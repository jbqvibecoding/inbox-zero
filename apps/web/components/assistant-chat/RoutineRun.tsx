import { ChatDateDivider } from "@/components/assistant-chat/ChatDateDivider";
import {
  InlineEmailCard,
  InlineEmailList,
} from "@/components/assistant-chat/inline-email-card";
import type { RoutineRunData } from "@/utils/automation-jobs/thread";

// The text comes from a model that read untrusted emails, so it's shown as
// plain text: markdown could load a remote image that leaks what it read.
export function RoutineRun({ run }: { run: RoutineRunData }) {
  return (
    <div className="flex flex-col gap-3 py-2">
      <ChatDateDivider date={new Date(run.ranAt)} showTime />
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
