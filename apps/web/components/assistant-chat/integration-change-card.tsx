"use client";

import { ExternalLinkIcon } from "lucide-react";
import { useAction } from "next-safe-action/hooks";
import { formatToolLabel } from "@/components/assistant-chat/tool-label";
import { Badge } from "@/components/Badge";
import { ExpandableText } from "@/components/ExpandableText";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
} from "@/components/ui/card";
import { useChat } from "@/providers/ChatProvider";
import { useAccount } from "@/providers/EmailAccountProvider";
import { confirmAssistantIntegrationChange } from "@/utils/actions/assistant-chat";
import type { PendingIntegrationChangeToolOutput } from "@/utils/actions/assistant-chat.validation";
import { getActionErrorMessage } from "@/utils/error";

const EMPTY_VALUE = "(empty)";

/** A change the assistant prepared in one of the user's connected apps. */
export function PendingIntegrationChangeCard({
  output,
  chatMessageId,
  toolCallId,
  disableConfirm,
}: {
  output: PendingIntegrationChangeToolOutput;
  chatMessageId: string;
  toolCallId: string;
  disableConfirm: boolean;
}) {
  const { emailAccountId } = useAccount();
  const { chatId } = useChat();
  const { execute, isExecuting, hasErrored, result } = useAction(
    confirmAssistantIntegrationChange.bind(null, emailAccountId),
  );

  const { app, tool, args } = output.change;
  const confirmed =
    result.data?.confirmationResult ?? output.confirmationResult;
  // Confirming a change that was cut off again could write it twice
  const wasSent = !confirmed && output.confirmationState === "processing";
  const canConfirm = !confirmed && !wasSent;
  const error = hasErrored
    ? getActionErrorMessage(
        result,
        `Couldn't tell whether this went through. Check ${app} before trying again.`,
      )
    : output.confirmationError;

  return (
    <Card>
      <CardHeader className="px-4 py-3.5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-medium">
              {getLabel(tool)} in {app}
            </h3>
            {canConfirm && (
              <p className="mt-1 text-xs text-muted-foreground">
                Pending confirmation
              </p>
            )}
            {wasSent && (
              <p className="mt-1 text-xs text-muted-foreground">
                Already sent. Check {app} to see whether it went through.
              </p>
            )}
          </div>
          {confirmed && (
            <Badge color="green" className="text-xs">
              Done
            </Badge>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-3 px-4 py-3.5">
        <dl className="space-y-3">
          {getDetails(args).map(({ label, value }) => (
            <div key={label}>
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="mt-0.5 text-sm">
                <ExpandableText text={value} />
              </dd>
            </div>
          ))}
        </dl>
        {confirmed?.warning && (
          <p className="text-xs text-destructive">{confirmed.warning}</p>
        )}
        {canConfirm && !isExecuting && error && (
          <p className="text-xs text-destructive">{error}</p>
        )}
      </CardContent>

      {confirmed?.url && (
        <CardFooter className="justify-end border-t px-4 py-3">
          <Button variant="outline" size="sm" asChild>
            <a href={confirmed.url} target="_blank" rel="noopener noreferrer">
              <ExternalLinkIcon className="mr-2 size-4" />
              Open in {app}
            </a>
          </Button>
        </CardFooter>
      )}

      {canConfirm && (
        <CardFooter className="justify-end border-t px-4 py-3">
          <Button
            onClick={() =>
              chatId && execute({ chatId, chatMessageId, toolCallId })
            }
            disabled={disableConfirm || !chatId || isExecuting}
            loading={isExecuting}
            size="sm"
          >
            Confirm
          </Button>
        </CardFooter>
      )}
    </Card>
  );
}

/** Every value the app will get. An empty one can clear a field, so it shows. */
function getDetails(
  fields: object,
  parentLabel?: string,
): { label: string; value: string }[] {
  // Saving the chat reorders the fields: Postgres puts the shorter names first.
  // Doing the same here keeps them from moving when the saved chat loads.
  const entries = Object.entries(fields).sort(
    ([a], [b]) => a.length - b.length || (a < b ? -1 : 1),
  );
  return entries.flatMap(([key, value]) =>
    getFieldDetails(
      parentLabel ? `${parentLabel} › ${getLabel(key)}` : getLabel(key),
      value,
    ),
  );
}

function getFieldDetails(
  label: string,
  value: unknown,
): { label: string; value: string }[] {
  if (Array.isArray(value)) {
    if (value.some((item) => typeof item === "object")) {
      return value.flatMap((item, index) =>
        getFieldDetails(
          value.length > 1 ? `${label} ${index + 1}` : label,
          item,
        ),
      );
    }
    return [{ label, value: value.join(", ") || EMPTY_VALUE }];
  }

  if (typeof value === "object" && value !== null) {
    const details = getDetails(value, label);
    return details.length ? details : [{ label, value: EMPTY_VALUE }];
  }

  if (typeof value === "boolean")
    return [{ label, value: value ? "Yes" : "No" }];
  return [{ label, value: String(value ?? "") || EMPTY_VALUE }];
}

function getLabel(name: string) {
  const label = formatToolLabel(name);
  return label.charAt(0).toUpperCase() + label.slice(1);
}
