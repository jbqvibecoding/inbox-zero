"use client";

import { useMemo } from "react";
import { useAction } from "next-safe-action/hooks";
import { formatDistanceToNow } from "date-fns";
import type { GetApprovalsResponse } from "@/app/api/user/approvals/route";
import { LoadingContent } from "@/components/LoadingContent";
import { AlertBasic } from "@/components/Alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { EmailMessageCell } from "@/components/EmailMessageCell";
import { RuleActions } from "@/components/RuleActions";
import { toastError, toastInfo, toastSuccess } from "@/components/Toast";
import { useAccount } from "@/providers/EmailAccountProvider";
import { usePendingApprovals } from "@/hooks/usePendingApprovals";
import { useMessagesBatch } from "@/hooks/useMessagesBatch";
import {
  approveActionAction,
  rejectActionAction,
} from "@/utils/actions/action-approval";
import {
  APPROVAL_EXPIRY_DAYS,
  type ApprovalOutcome,
} from "@/utils/action-approval";
import { getActionErrorMessage } from "@/utils/error";
import type { ParsedMessage } from "@/utils/types";

type Approval = GetApprovalsResponse["approvals"][number];

export function Approvals() {
  const { data, isLoading, error, mutate } = usePendingApprovals();
  const approvals = data?.approvals ?? [];
  const messageIds = useMemo(
    () => approvals.map((approval) => approval.executedRule.messageId),
    [approvals],
  );
  const { data: messagesData, isLoading: messagesLoading } = useMessagesBatch({
    ids: messageIds,
  });
  const messagesById = useMemo(
    () =>
      new Map(
        (messagesData?.messages ?? []).map((message) => [message.id, message]),
      ),
    [messagesData],
  );

  return (
    <Card className="mt-2">
      <LoadingContent loading={isLoading} error={error}>
        {approvals.length ? (
          <Table className="max-sm:block">
            <TableBody className="max-sm:block">
              {approvals.map((approval) => (
                <ApprovalRow
                  key={approval.id}
                  approval={approval}
                  message={messagesById.get(approval.executedRule.messageId)}
                  messageLoading={messagesLoading}
                  onDecided={() => mutate()}
                />
              ))}
            </TableBody>
          </Table>
        ) : (
          <AlertBasic
            title="Nothing waiting for approval"
            description={`Turn on "Ask me first" for a reply, send, forward, webhook, or integration action in a rule. When the rule matches an email, that action waits here until you approve or reject it. Anything you leave for ${APPROVAL_EXPIRY_DAYS} days expires without running.`}
          />
        )}
      </LoadingContent>
    </Card>
  );
}

function ApprovalRow({
  approval,
  message,
  messageLoading,
  onDecided,
}: {
  approval: Approval;
  message?: ParsedMessage;
  messageLoading: boolean;
  onDecided: () => void;
}) {
  const { emailAccountId, provider, userEmail } = useAccount();

  const { execute: approve, isExecuting: isApproving } = useAction(
    approveActionAction.bind(null, emailAccountId),
    {
      onSuccess: ({ data }) => {
        if (data) showApprovalOutcome(data.outcome);
        onDecided();
      },
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
        onDecided();
      },
    },
  );

  const { execute: reject, isExecuting: isRejecting } = useAction(
    rejectActionAction.bind(null, emailAccountId),
    {
      onSuccess: () => {
        toastSuccess({ description: "Rejected. Nothing was run." });
        onDecided();
      },
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
        onDecided();
      },
    },
  );

  const isDeciding = isApproving || isRejecting;

  return (
    <TableRow className="max-sm:flex max-sm:flex-col">
      <TableCell className="align-top max-sm:pb-2">
        {message ? (
          <EmailMessageCell
            sender={message.headers.from}
            subject={message.headers.subject}
            snippet={message.snippet}
            userEmail={userEmail}
            threadId={approval.executedRule.threadId}
            messageId={approval.executedRule.messageId}
            labelIds={message.labelIds}
          />
        ) : messageLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-4 w-72" />
          </div>
        ) : (
          <span className="text-sm text-muted-foreground">
            Email unavailable
          </span>
        )}
        <div className="mt-1 text-xs text-muted-foreground">
          {approval.executedRule.rule
            ? `Rule: ${approval.executedRule.rule.name} · `
            : null}
          {formatDistanceToNow(new Date(approval.createdAt), {
            addSuffix: true,
          })}
        </div>
      </TableCell>
      <TableCell className="align-top max-sm:pt-0">
        <div className="flex flex-col gap-3">
          <RuleActions actions={[approval]} provider={provider} labels={[]} />
          <div className="flex gap-2">
            <Button
              size="sm"
              loading={isApproving}
              disabled={isDeciding}
              onClick={() => approve({ executedActionId: approval.id })}
            >
              Approve
            </Button>
            <Button
              size="sm"
              variant="outline"
              loading={isRejecting}
              disabled={isDeciding}
              onClick={() => reject({ executedActionId: approval.id })}
            >
              Reject
            </Button>
          </div>
        </div>
      </TableCell>
    </TableRow>
  );
}

function showApprovalOutcome(outcome: ApprovalOutcome) {
  const { tone, title, description } = APPROVAL_OUTCOME_MESSAGES[outcome];
  if (tone === "success") toastSuccess({ title, description });
  else if (tone === "error") toastError({ title, description });
  else toastInfo({ title, description });
}

const APPROVAL_OUTCOME_MESSAGES: Record<
  ApprovalOutcome,
  { tone: "success" | "info" | "error"; title: string; description: string }
> = {
  SUCCEEDED: {
    tone: "success",
    title: "Approved",
    description: "The action ran.",
  },
  SKIPPED: {
    tone: "info",
    title: "Approved",
    description: "There was nothing left for this action to do.",
  },
  FAILED: {
    tone: "error",
    title: "Approved, but the action failed",
    description: "Something went wrong while running it.",
  },
  EXPIRED: {
    tone: "info",
    title: "Expired",
    description: `This waited more than ${APPROVAL_EXPIRY_DAYS} days, so it didn't run.`,
  },
  ALREADY_REPLIED: {
    tone: "info",
    title: "Reply not sent",
    description: "You already replied in this thread.",
  },
  EMAIL_MISSING: {
    tone: "info",
    title: "Not run",
    description: "The email no longer exists.",
  },
};
