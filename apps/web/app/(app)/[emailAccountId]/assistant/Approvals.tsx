"use client";

import { useMemo } from "react";
import { useAction } from "next-safe-action/hooks";
import { formatDistanceToNow } from "date-fns";
import { ShieldCheckIcon } from "lucide-react";
import { useLocalStorage } from "usehooks-ts";
import type { GetApprovalsResponse } from "@/app/api/user/approvals/route";
import type { GetStopAskingSuggestionsResponse } from "@/app/api/user/approvals/suggestions/route";
import { LoadingContent } from "@/components/LoadingContent";
import { AlertBasic } from "@/components/Alert";
import { Button } from "@/components/ui/button";
import { ActionCard, Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { EmailMessageCell } from "@/components/EmailMessageCell";
import { RuleActions } from "@/components/RuleActions";
import { DeliveryChannelsSetting } from "@/components/messaging/DeliveryChannelsSetting";
import { toastError, toastInfo, toastSuccess } from "@/components/Toast";
import { MessagingRoutePurpose } from "@/generated/prisma/enums";
import { useAccount } from "@/providers/EmailAccountProvider";
import { usePendingApprovals } from "@/hooks/usePendingApprovals";
import { useStopAskingSuggestions } from "@/hooks/useStopAskingSuggestions";
import { useMessagingChannels } from "@/hooks/useMessagingChannels";
import { useMessagesBatch } from "@/hooks/useMessagesBatch";
import {
  approveActionAction,
  rejectActionAction,
  stopAskingForApprovalAction,
} from "@/utils/actions/action-approval";
import {
  APPROVAL_DECISION_MESSAGES,
  APPROVAL_EXPIRY_DAYS,
  type ApprovalDecision,
  STOP_ASKING_STREAK,
} from "@/utils/action-approval";
import { ACTION_TYPE_LABELS } from "@/utils/action-display";
import { getActionErrorMessage } from "@/utils/error";
import type { ParsedMessage } from "@/utils/types";

type Approval = GetApprovalsResponse["approvals"][number];
type StopAskingSuggestion =
  GetStopAskingSuggestionsResponse["suggestions"][number];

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
    <div className="mt-2 space-y-4">
      <StopAskingSuggestions />
      <Card>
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
      <ApprovalChatApps />
    </div>
  );
}

function StopAskingSuggestions() {
  const { data, mutate } = useStopAskingSuggestions();
  // Hidden until the rule's actions change, which starts a new streak.
  const [hidden, setHidden] = useLocalStorage<Record<string, number>>(
    "approvals-stop-asking-hidden",
    {},
    { initializeWithValue: false },
  );

  const suggestions = (data?.suggestions ?? []).filter(
    (suggestion) =>
      hidden[getSuggestionKey(suggestion)] !== getSuggestionSince(suggestion),
  );
  if (!suggestions.length) return null;

  return suggestions.map((suggestion) => (
    <StopAskingSuggestionCard
      key={getSuggestionKey(suggestion)}
      suggestion={suggestion}
      onStopped={() => mutate()}
      onHide={() =>
        setHidden((current) => ({
          ...current,
          [getSuggestionKey(suggestion)]: getSuggestionSince(suggestion),
        }))
      }
    />
  ));
}

function StopAskingSuggestionCard({
  suggestion,
  onStopped,
  onHide,
}: {
  suggestion: StopAskingSuggestion;
  onStopped: () => void;
  onHide: () => void;
}) {
  const { emailAccountId } = useAccount();
  const actionLabel = ACTION_TYPE_LABELS[suggestion.actionType];

  const { execute, isExecuting } = useAction(
    stopAskingForApprovalAction.bind(null, emailAccountId),
    {
      onSuccess: () => {
        toastSuccess({
          description: `${actionLabel} in ${suggestion.ruleName} will run without asking.`,
        });
        onStopped();
      },
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
      },
    },
  );

  return (
    <ActionCard
      variant="blue"
      className="max-w-none"
      icon={<ShieldCheckIcon className="h-5 w-5" />}
      title={`You approved ${actionLabel} in ${suggestion.ruleName} ${STOP_ASKING_STREAK} times in a row`}
      description="Let it run without asking? Anything already waiting still needs your decision."
      action={
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            size="sm"
            loading={isExecuting}
            onClick={() =>
              execute({
                ruleId: suggestion.ruleId,
                actionType: suggestion.actionType,
              })
            }
          >
            Stop asking
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={isExecuting}
            onClick={onHide}
          >
            Not now
          </Button>
        </div>
      }
    />
  );
}

function ApprovalChatApps() {
  const { data } = useMessagingChannels();
  const canUseChatApps =
    !!data?.availableProviders.length ||
    !!data?.channels.some((channel) => channel.isConnected);
  if (!canUseChatApps) return null;

  return (
    <DeliveryChannelsSetting
      title="Ask me in Slack, Teams, or Telegram"
      description="Get each approval request in a chat app, with Approve and Reject buttons. Only the person who connected the app can decide."
      purpose={MessagingRoutePurpose.APPROVALS}
      featureLabel="approval requests"
      connectSlackCta="Want to approve from Slack?"
    />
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
        if (data) showApprovalDecision(data.outcome);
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
        showApprovalDecision("REJECTED");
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

function showApprovalDecision(decision: ApprovalDecision) {
  const { tone, title, description } = APPROVAL_DECISION_MESSAGES[decision];
  if (tone === "success") toastSuccess({ title, description });
  else if (tone === "error") toastError({ title, description });
  else toastInfo({ title, description });
}

function getSuggestionKey(suggestion: StopAskingSuggestion) {
  return `${suggestion.ruleId}:${suggestion.actionType}`;
}

function getSuggestionSince(suggestion: StopAskingSuggestion) {
  return new Date(suggestion.since).getTime();
}
