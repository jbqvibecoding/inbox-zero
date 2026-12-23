"use client";

import Link from "next/link";
import { useAction } from "next-safe-action/hooks";
import {
  BellIcon,
  MailMinusIcon,
  RepeatIcon,
  ShieldCheckIcon,
  SunIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import type { GetAssistantSuggestionsResponse } from "@/app/api/user/assistant/suggestions/route";
import { toastError, toastSuccess } from "@/components/Toast";
import { Tooltip } from "@/components/Tooltip";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { useAssistantSuggestions } from "@/hooks/useAssistantSuggestions";
import { usePremium } from "@/hooks/usePremium";
import { useProductAnalytics } from "@/hooks/useProductAnalytics";
import { useAccount } from "@/providers/EmailAccountProvider";
import { STOP_ASKING_STREAK } from "@/utils/action-approval";
import { getActionLabel } from "@/utils/action-display";
import { stopAskingForApprovalAction } from "@/utils/actions/action-approval";
import {
  decidePatternSuggestionAction,
  dismissAssistantSuggestionAction,
} from "@/utils/actions/assistant-suggestions";
import type { DismissAssistantSuggestionBody } from "@/utils/actions/assistant-suggestions.validation";
import { toggleFollowUpRemindersAction } from "@/utils/actions/follow-up-reminders";
import { getSuggestionDismissalKey } from "@/utils/assistant-suggestions/dismissals";
import { DEFAULT_FOLLOW_UP_DAYS } from "@/utils/actions/follow-up-reminders.validation";
import { getActionErrorMessage } from "@/utils/error";
import { prefixPath } from "@/utils/path";

type Suggestion = GetAssistantSuggestionsResponse["suggestions"][number];

// Renders nothing while loading or on error, so the centered new-chat layout
// doesn't jump for a feed that may be empty.
export function AssistantSuggestions({
  onSendMessage,
  onStartThread,
}: {
  onSendMessage: (text: string) => void;
  onStartThread: (text: string) => void;
}) {
  const { hasAiAccess } = usePremium();
  const { data, mutate } = useAssistantSuggestions({ enabled: hasAiAccess });
  if (!data?.suggestions.length) return null;

  // A card that was acted on is dropped from the cached feed right away;
  // otherwise the main chat shows it again until the feed reloads.
  const removeFromFeed = (suggestion: Suggestion) =>
    mutate(
      (current) =>
        current && {
          suggestions: current.suggestions.filter(
            (item) => item !== suggestion,
          ),
        },
      { revalidate: false },
    );

  return (
    <section aria-label="Suggestions" className="mt-8">
      <h2 className="mb-2 text-xs font-medium text-muted-foreground">
        Things I noticed
      </h2>
      <ItemGroup className="gap-2">
        {data.suggestions.map((suggestion) => (
          <SuggestionCard
            key={getSuggestionKey(suggestion)}
            suggestion={suggestion}
            onSendMessage={(text) => {
              removeFromFeed(suggestion);
              onSendMessage(text);
            }}
            onStartThread={(text) => {
              removeFromFeed(suggestion);
              onStartThread(text);
            }}
            onChanged={() => mutate()}
          />
        ))}
      </ItemGroup>
    </section>
  );
}

function SuggestionCard({
  suggestion,
  onSendMessage,
  onStartThread,
  onChanged,
}: {
  suggestion: Suggestion;
  onSendMessage: (text: string) => void;
  onStartThread: (text: string) => void;
  onChanged: () => void;
}) {
  const { emailAccountId } = useAccount();
  const analytics = useProductAnalytics("assistant_chat");
  const { execute: dismiss, isExecuting: isDismissing } = useAction(
    dismissAssistantSuggestionAction.bind(null, emailAccountId),
    {
      onSuccess: () => onChanged(),
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
      },
    },
  );
  const { execute: decidePattern, isExecuting: isDecidingPattern } = useAction(
    decidePatternSuggestionAction.bind(null, emailAccountId),
    {
      onSuccess: () => onChanged(),
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
      },
    },
  );

  const { icon: Icon, title, description } = getSuggestionText(suggestion);
  const track = (action: "primary" | "dismiss") =>
    analytics.captureAction("chat_suggestion_card_clicked", {
      suggestion_type: suggestion.type,
      card_action: action,
    });

  return (
    <Item variant="outline" size="sm" role="listitem" className="bg-background">
      <ItemMedia variant="icon">
        <Icon />
      </ItemMedia>
      {/* The 16rem base moves the buttons to their own row on narrow cards,
          such as on phones or in the chat side panel. Rule names and email
          addresses can be long unbroken words. */}
      <ItemContent className="min-w-0 flex-[1_1_16rem] [overflow-wrap:anywhere]">
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {description}
        </ItemDescription>
      </ItemContent>
      <ItemActions className="ml-auto">
        <PrimaryAction
          suggestion={suggestion}
          onSendMessage={onSendMessage}
          onStartThread={onStartThread}
          onChanged={onChanged}
          onClick={() => track("primary")}
        />
        <Tooltip content="Not now">
          <Button
            variant="ghost"
            size="iconSm"
            loading={isDismissing || isDecidingPattern}
            onClick={() => {
              track("dismiss");
              if (suggestion.type === "repeated-task") {
                decidePattern({ id: suggestion.id, decision: "DISMISSED" });
              } else {
                dismiss(getDismissInput(suggestion));
              }
            }}
          >
            <XIcon className="size-4" />
            <span className="sr-only">Not now</span>
          </Button>
        </Tooltip>
      </ItemActions>
    </Item>
  );
}

function PrimaryAction({
  suggestion,
  onSendMessage,
  onStartThread,
  onChanged,
  onClick,
}: {
  suggestion: Suggestion;
  onSendMessage: (text: string) => void;
  onStartThread: (text: string) => void;
  onChanged: () => void;
  onClick: () => void;
}) {
  const { emailAccountId } = useAccount();

  switch (suggestion.type) {
    case "rule-corrections":
      return (
        <FixWithChatButton
          suggestion={suggestion}
          onStartThread={onStartThread}
          onClick={onClick}
        />
      );
    case "stop-asking":
      return (
        <StopAskingButton
          suggestion={suggestion}
          onChanged={onChanged}
          onClick={onClick}
        />
      );
    case "repeated-task":
      return (
        <SetUpPatternButton
          suggestion={suggestion}
          onSendMessage={onSendMessage}
          onClick={onClick}
        />
      );
    case "follow-up-reminders":
      return <TurnOnRemindersButton onChanged={onChanged} onClick={onClick} />;
    case "rarely-read-senders":
      return (
        <Button size="sm" asChild>
          <Link
            href={prefixPath(
              emailAccountId,
              "/bulk-unsubscribe?select=suggested",
            )}
            onClick={onClick}
          >
            Review
          </Link>
        </Button>
      );
    case "morning-briefing":
      return (
        <Button size="sm" asChild>
          <Link
            href={prefixPath(
              emailAccountId,
              "/automation?tab=routines&template=morning-briefing",
            )}
            onClick={onClick}
          >
            Set up
          </Link>
        </Button>
      );
  }
}

function StopAskingButton({
  suggestion,
  onChanged,
  onClick,
}: {
  suggestion: Extract<Suggestion, { type: "stop-asking" }>;
  onChanged: () => void;
  onClick: () => void;
}) {
  const { emailAccountId } = useAccount();
  const { execute, isExecuting } = useAction(
    stopAskingForApprovalAction.bind(null, emailAccountId),
    {
      onSuccess: () => {
        toastSuccess({
          description: `${getSuggestionActionLabel(suggestion)} in ${suggestion.ruleName} will run without asking.`,
        });
        onChanged();
      },
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
      },
    },
  );

  return (
    <Button
      size="sm"
      loading={isExecuting}
      onClick={() => {
        onClick();
        execute({
          ruleId: suggestion.ruleId,
          actionType: suggestion.actionType,
          integrationName: suggestion.integrationName,
        });
      }}
    >
      Stop asking
    </Button>
  );
}

// Once the user acts on the card it shouldn't keep asking, even if the chat
// ends without a change, so it's hidden the way Not now hides it: it comes
// back only when more corrections arrive.
function FixWithChatButton({
  suggestion,
  onStartThread,
  onClick,
}: {
  suggestion: Extract<Suggestion, { type: "rule-corrections" }>;
  onStartThread: (text: string) => void;
  onClick: () => void;
}) {
  const { emailAccountId } = useAccount();
  const { execute } = useAction(
    dismissAssistantSuggestionAction.bind(null, emailAccountId),
  );

  return (
    <Button
      size="sm"
      onClick={() => {
        onClick();
        execute(getDismissInput(suggestion));
        onStartThread(suggestion.chatMessage);
      }}
    >
      Fix with chat
    </Button>
  );
}

function SetUpPatternButton({
  suggestion,
  onSendMessage,
  onClick,
}: {
  suggestion: Extract<Suggestion, { type: "repeated-task" }>;
  onSendMessage: (text: string) => void;
  onClick: () => void;
}) {
  const { emailAccountId } = useAccount();
  const { execute } = useAction(
    decidePatternSuggestionAction.bind(null, emailAccountId),
  );

  return (
    <Button
      size="sm"
      onClick={() => {
        onClick();
        execute({ id: suggestion.id, decision: "ACCEPTED" });
        onSendMessage(suggestion.chatMessage);
      }}
    >
      Set it up
    </Button>
  );
}

function TurnOnRemindersButton({
  onChanged,
  onClick,
}: {
  onChanged: () => void;
  onClick: () => void;
}) {
  const { emailAccountId } = useAccount();
  const { execute, isExecuting } = useAction(
    toggleFollowUpRemindersAction.bind(null, emailAccountId),
    {
      onSuccess: () => {
        toastSuccess({ description: "Follow-up reminders are on." });
        onChanged();
      },
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
      },
    },
  );

  return (
    <Button
      size="sm"
      loading={isExecuting}
      onClick={() => {
        onClick();
        execute({ enabled: true });
      }}
    >
      Turn on
    </Button>
  );
}

function getSuggestionText(suggestion: Suggestion) {
  switch (suggestion.type) {
    case "rule-corrections":
      return {
        icon: WrenchIcon,
        title: `“${suggestion.ruleName}” keeps labeling emails you unlabel`,
        description: `You removed its label from ${suggestion.emailCount} emails in the last 2 weeks. Its instructions may be too broad.`,
      };
    case "stop-asking":
      return {
        icon: ShieldCheckIcon,
        title: `You approved ${getSuggestionActionLabel(suggestion)} in ${suggestion.ruleName} ${STOP_ASKING_STREAK} times in a row`,
        description:
          "Let it run without asking? Anything already waiting still needs your decision.",
      };
    case "repeated-task":
      return {
        icon: RepeatIcon,
        title: suggestion.title,
        description: suggestion.observation,
      };
    case "follow-up-reminders":
      return {
        icon: BellIcon,
        title: `No reply in ${DEFAULT_FOLLOW_UP_DAYS}+ days on ${suggestion.threadCount} emails you sent`,
        description: suggestion.draftsNudges
          ? "Turn on follow-up reminders to label them and draft a nudge."
          : "Turn on follow-up reminders to label them.",
      };
    case "rarely-read-senders":
      return {
        icon: MailMinusIcon,
        title: `You rarely open emails from ${suggestion.topSender} and ${suggestion.senderCount - 1} others`,
        description: "Unsubscribe or archive them in one go.",
      };
    case "morning-briefing":
      return {
        icon: SunIcon,
        title: "Get a morning briefing",
        description:
          "Every weekday at 8: today's meetings, emails you owe a reply, and anything waiting for your approval.",
      };
  }
}

function getSuggestionActionLabel({
  actionType,
  integrationName,
}: Extract<Suggestion, { type: "stop-asking" }>) {
  return getActionLabel({ type: actionType, integrationName });
}

function getSuggestionKey(suggestion: Suggestion) {
  if (suggestion.type === "repeated-task") {
    return `repeated-task:${suggestion.id}`;
  }
  return getSuggestionDismissalKey(getDismissInput(suggestion));
}

function getDismissInput(
  suggestion: Exclude<Suggestion, { type: "repeated-task" }>,
): DismissAssistantSuggestionBody {
  switch (suggestion.type) {
    case "rule-corrections":
      return { type: suggestion.type, ruleId: suggestion.ruleId };
    case "stop-asking":
      return {
        type: suggestion.type,
        ruleId: suggestion.ruleId,
        actionType: suggestion.actionType,
        integrationName: suggestion.integrationName,
      };
    default:
      return { type: suggestion.type };
  }
}
