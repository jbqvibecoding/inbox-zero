"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useAction } from "next-safe-action/hooks";
import { useQueryState } from "nuqs";
import { formatDistanceToNow } from "date-fns";
import {
  MoreHorizontalIcon,
  PenIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import type { GetRoutinesResponse } from "@/app/api/user/routines/route";
import {
  type RoutineEditorState,
  RoutineDialog,
} from "@/app/(app)/[emailAccountId]/assistant/RoutineDialog";
import { LoadingContent } from "@/components/LoadingContent";
import { PremiumAlertWithData } from "@/components/PremiumAlert";
import { TimezoneDetector } from "@/components/TimezoneDetector";
import { Toggle } from "@/components/Toggle";
import { toastError, toastSuccess } from "@/components/Toast";
import { MutedText } from "@/components/Typography";
import { DeliveryChannelsSetting } from "@/components/messaging/DeliveryChannelsSetting";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import {
  AutomationJobRunStatus,
  MessagingRoutePurpose,
} from "@/generated/prisma/enums";
import { useMessagingChannels } from "@/hooks/useMessagingChannels";
import { usePremium } from "@/hooks/usePremium";
import { isRoutineRunInProgress, useRoutines } from "@/hooks/useRoutines";
import { useAccount } from "@/providers/EmailAccountProvider";
import {
  deleteRoutineAction,
  runRoutineNowAction,
  updateRoutineAction,
} from "@/utils/actions/routines";
import {
  ROUTINE_TEMPLATES,
  type RoutineTemplate,
} from "@/utils/automation-jobs/templates";
import { ROUTINE_WEEKDAYS } from "@/utils/automation-jobs/schedule";
import { formatInUserTimezone } from "@/utils/date";
import { getActionErrorMessage } from "@/utils/error";
import { getMessagingProviderName } from "@/utils/messaging/platforms";
import { getMessagingFeatureRouteSummary } from "@/utils/messaging/routes";
import { prefixPath } from "@/utils/path";
import { isActivePremium } from "@/utils/premium";

type Routine = GetRoutinesResponse["routines"][number];

export function Routines() {
  const { data, isLoading, error, mutate } = useRoutines();
  const { data: channelsData } = useMessagingChannels();
  const { premium, isLoading: isLoadingPremium } = usePremium();
  const [editor, setEditor] = useState<RoutineEditorState | null>(null);

  const canUseRoutines = isActivePremium(premium);
  const chatAppNames = [
    ...new Set(
      (channelsData?.channels ?? [])
        .filter(
          (channel) =>
            channel.isConnected &&
            getMessagingFeatureRouteSummary(
              channel.destinations,
              MessagingRoutePurpose.SCHEDULED_CHECK_INS,
            ).enabled,
        )
        .map((channel) => getMessagingProviderName(channel.provider)),
    ),
  ];
  const canUseChatApps =
    !!channelsData?.availableProviders.length ||
    !!channelsData?.channels.some((channel) => channel.isConnected);

  const startFromTemplate = (template?: RoutineTemplate) =>
    setEditor(getCreateEditorState(template));

  // A link such as the chat's morning briefing suggestion opens the template
  // once, then drops the param so a reload doesn't reopen it.
  const [templateParam, setTemplateParam] = useQueryState("template");
  useEffect(() => {
    if (!templateParam || !data || isLoadingPremium) return;

    const template = ROUTINE_TEMPLATES.find(({ id }) => id === templateParam);
    if (template && canUseRoutines && data.routines.length < data.maxRoutines) {
      setEditor(getCreateEditorState(template));
    }
    setTemplateParam(null);
  }, [templateParam, data, isLoadingPremium, canUseRoutines, setTemplateParam]);

  return (
    <div className="mt-2 space-y-4">
      {/* Routines run on the account timezone, so fill it in or offer to update it. */}
      <TimezoneDetector onTimezoneChange={() => mutate()} />

      {!isLoadingPremium && !canUseRoutines && (
        <PremiumAlertWithData activeOnly />
      )}

      <LoadingContent loading={isLoading} error={error}>
        {data &&
          (data.routines.length > 0 ? (
            <Card>
              <div className="flex items-center justify-between gap-3 border-b px-4 py-3 max-sm:flex-col max-sm:items-start">
                <MutedText>
                  Scheduled AI briefings on your inbox, calendar, and
                  follow-ups.
                </MutedText>
                <NewRoutineMenu
                  disabled={
                    !canUseRoutines || data.routines.length >= data.maxRoutines
                  }
                  onPick={startFromTemplate}
                />
              </div>
              {data.routines.map((routine) => (
                <RoutineRow
                  key={routine.id}
                  routine={routine}
                  accountTimezone={data.timezone}
                  chatAppNames={chatAppNames}
                  canUseRoutines={canUseRoutines}
                  onEdit={() => setEditor({ mode: "edit", routine })}
                  onChanged={() => mutate()}
                />
              ))}
            </Card>
          ) : (
            <RoutineTemplates
              disabled={!canUseRoutines}
              onPick={startFromTemplate}
            />
          ))}
      </LoadingContent>

      {canUseChatApps && (
        <DeliveryChannelsSetting
          title="Get routines in Slack, Teams, or Telegram"
          description="Routines sent to chat apps go to every app where Routines is on."
          purpose={MessagingRoutePurpose.SCHEDULED_CHECK_INS}
          featureLabel="routines"
          connectSlackCta="Want your routines in Slack?"
        />
      )}

      {editor && data && (
        <RoutineDialog
          // Remount for each routine so the form starts from its values.
          key={editor.mode === "edit" ? editor.routine.id : "new"}
          state={editor}
          timezone={data.timezone}
          chatAppNames={chatAppNames}
          canUseChatApps={canUseChatApps}
          onClose={() => setEditor(null)}
          onSaved={() => {
            setEditor(null);
            mutate();
          }}
        />
      )}
    </div>
  );
}

function RoutineTemplates({
  disabled,
  onPick,
}: {
  disabled: boolean;
  onPick: (template?: RoutineTemplate) => void;
}) {
  return (
    <Card>
      <CardContent className="space-y-4 p-4 sm:p-6">
        <div>
          <h3 className="font-semibold">Start with a routine</h3>
          <MutedText>
            On a schedule you choose, AI reviews your inbox, calendar, and
            follow-ups, then tells you only what needs you.
          </MutedText>
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          {ROUTINE_TEMPLATES.map((template) => (
            <div
              key={template.id}
              className="flex flex-col justify-between gap-3 rounded-lg border p-4"
            >
              <div className="space-y-1">
                <div className="font-medium">{template.name}</div>
                <MutedText>{template.summary}</MutedText>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                aria-label={`Use ${template.name}`}
                onClick={() => onPick(template)}
              >
                Use template
              </Button>
            </div>
          ))}
        </div>
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          onClick={() => onPick()}
        >
          <PlusIcon className="mr-2 size-4" />
          Start from scratch
        </Button>
      </CardContent>
    </Card>
  );
}

function NewRoutineMenu({
  disabled,
  onPick,
}: {
  disabled: boolean;
  onPick: (template?: RoutineTemplate) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" disabled={disabled}>
          <PlusIcon className="mr-2 size-4" />
          New routine
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {ROUTINE_TEMPLATES.map((template) => (
          <DropdownMenuItem key={template.id} onClick={() => onPick(template)}>
            {template.name}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => onPick()}>
          Start from scratch
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function RoutineRow({
  routine,
  accountTimezone,
  chatAppNames,
  canUseRoutines,
  onEdit,
  onChanged,
}: {
  routine: Routine;
  accountTimezone: string;
  chatAppNames: string[];
  canUseRoutines: boolean;
  onEdit: () => void;
  onChanged: () => void;
}) {
  const { emailAccountId } = useAccount();

  const { execute: toggle, isExecuting: isToggling } = useAction(
    updateRoutineAction.bind(null, emailAccountId),
    {
      onSuccess: () => onChanged(),
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
        onChanged();
      },
    },
  );
  const { execute: runNow, isExecuting: isStarting } = useAction(
    runRoutineNowAction.bind(null, emailAccountId),
    {
      onSuccess: () => {
        toastSuccess({
          description: `Running ${routine.name}. The result will be in its chat within a minute or two.`,
        });
        onChanged();
      },
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
      },
    },
  );
  const { execute: remove } = useAction(
    deleteRoutineAction.bind(null, emailAccountId),
    {
      onSuccess: () => {
        toastSuccess({ description: "Routine deleted" });
        onChanged();
      },
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
      },
    },
  );

  const isRunning = isRoutineRunInProgress(routine);

  return (
    <Item className="rounded-none border-0 border-b last:border-b-0 max-sm:flex-col max-sm:items-start">
      <ItemContent>
        <ItemTitle>{routine.name}</ItemTitle>
        <ItemDescription>
          {routine.scheduleDescription} ·{" "}
          {getDeliveryText(routine, chatAppNames)}
        </ItemDescription>
        <ItemDescription className="text-xs">
          {getStatusText(routine, isRunning)}
          {routine.timezone !== accountTimezone &&
            ` · Set up in ${routine.timezone}. Edit the time to use ${accountTimezone}.`}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {routine.chatId && (
          <Button size="sm" variant="outline" asChild>
            <Link
              href={prefixPath(
                emailAccountId,
                `/assistant?chatId=${routine.chatId}`,
              )}
              aria-label={`Open chat for ${routine.name}`}
            >
              Open chat
            </Link>
          </Button>
        )}
        <Toggle
          name={`routine-${routine.id}`}
          ariaLabel={`${routine.name} on`}
          enabled={routine.enabled}
          disabled={isToggling || (!routine.enabled && !canUseRoutines)}
          disabledTooltipText={
            !routine.enabled && !canUseRoutines
              ? "Upgrade to turn routines on"
              : undefined
          }
          onChange={(enabled) => toggle({ id: routine.id, enabled })}
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="iconSm"
              variant="ghost"
              aria-label={`${routine.name} options`}
            >
              <MoreHorizontalIcon className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={onEdit}>
              <PenIcon className="mr-2 size-4" />
              Edit
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={
                !routine.enabled || !canUseRoutines || isRunning || isStarting
              }
              onClick={() => runNow({ id: routine.id })}
            >
              <PlayIcon className="mr-2 size-4" />
              Run now
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => {
                if (confirm(`Delete the "${routine.name}" routine?`)) {
                  remove({ id: routine.id });
                }
              }}
            >
              <Trash2Icon className="mr-2 size-4" />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </ItemActions>
    </Item>
  );
}

function getDeliveryText(routine: Routine, chatAppNames: string[]) {
  const destinations: string[] = [];
  if (routine.sendEmail) destinations.push("Email");
  if (routine.sendToChat) destinations.push(...chatAppNames);

  const text = destinations.join(", ") || "Saved to its chat only";
  return routine.sendToChat && chatAppNames.length === 0
    ? `${text} (no chat app has Routines on)`
    : text;
}

function getStatusText(routine: Routine, isRunning: boolean) {
  if (isRunning) return "Running now…";

  const lastRun = routine.lastRun;
  const lastRunText = lastRun ? getLastRunText(lastRun) : null;
  if (!routine.enabled) {
    return lastRunText ? `Off · ${lastRunText}` : "Off";
  }

  const nextRunText = `Next ${formatInUserTimezone(
    new Date(routine.nextRunAt),
    routine.timezone,
    "EEE, MMM d 'at' h:mm a",
  )}`;
  return lastRunText ? `${nextRunText} · ${lastRunText}` : nextRunText;
}

function getLastRunText(lastRun: NonNullable<Routine["lastRun"]>) {
  const when = formatDistanceToNow(new Date(lastRun.at), { addSuffix: true });

  switch (lastRun.status) {
    case AutomationJobRunStatus.SENT:
      return `Last ran ${when}`;
    case AutomationJobRunStatus.SKIPPED:
      return `Skipped ${when}${lastRun.skipReason ? `: ${lastRun.skipReason}` : ""}`;
    case AutomationJobRunStatus.FAILED:
      return `Failed ${when}. It will try again at the next run.`;
    default:
      return null;
  }
}

function getCreateEditorState(template?: RoutineTemplate): RoutineEditorState {
  return {
    mode: "create",
    draft: template
      ? {
          name: template.name,
          prompt: template.prompt,
          days: template.days,
          time: template.time,
        }
      : { name: "", prompt: "", days: ROUTINE_WEEKDAYS, time: "09:00" },
  };
}
