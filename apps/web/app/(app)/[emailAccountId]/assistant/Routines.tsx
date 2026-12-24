"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useAction } from "next-safe-action/hooks";
import { useQueryState } from "nuqs";
import { formatDistanceToNow } from "date-fns";
import {
  EyeIcon,
  MoreHorizontalIcon,
  PenIcon,
  PlayIcon,
  Trash2Icon,
} from "lucide-react";
import type { GetRoutinesResponse } from "@/app/api/user/routines/route";
import {
  type RoutineEditorState,
  RoutineDialog,
} from "@/app/(app)/[emailAccountId]/assistant/RoutineDialog";
import { Badge } from "@/components/Badge";
import { LoadingContent } from "@/components/LoadingContent";
import { PremiumAlertWithData } from "@/components/PremiumAlert";
import { TimezoneDetector } from "@/components/TimezoneDetector";
import { Toggle } from "@/components/Toggle";
import { toastError, toastSuccess } from "@/components/Toast";
import { MutedText } from "@/components/Typography";
import { DeliveryChannelsSetting } from "@/components/messaging/DeliveryChannelsSetting";
import {
  getRoutineDraft,
  NewRoutineMenu,
  RoutineTemplates,
} from "@/components/routines/RoutineTemplates";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { setMemberOrganizationRoutineEnabledAction } from "@/utils/actions/organization-routine";
import {
  deleteRoutineAction,
  runRoutineNowAction,
  updateRoutineAction,
} from "@/utils/actions/routines";
import { ROUTINE_TEMPLATES } from "@/utils/automation-jobs/templates";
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
  const [viewedRoutine, setViewedRoutine] = useState<Routine | null>(null);

  const canUseRoutines = isActivePremium(premium);
  const ownRoutineCount = data?.routines.filter(
    (routine) => !routine.organizationRoutine,
  ).length;
  const canCreateRoutine =
    canUseRoutines &&
    !!data &&
    ownRoutineCount !== undefined &&
    ownRoutineCount < data.maxRoutines;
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

  // A link such as the chat's morning briefing suggestion opens the template
  // once, then drops the param so a reload doesn't reopen it.
  const [templateParam, setTemplateParam] = useQueryState("template");
  useEffect(() => {
    if (!templateParam || !data || isLoadingPremium) return;

    const template = ROUTINE_TEMPLATES.find(({ id }) => id === templateParam);
    if (template && canCreateRoutine) {
      setEditor({ mode: "create", draft: getRoutineDraft(template) });
    }
    setTemplateParam(null);
  }, [
    templateParam,
    data,
    isLoadingPremium,
    canCreateRoutine,
    setTemplateParam,
  ]);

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
                  AI briefings on a schedule, or when an email you care about
                  arrives.
                </MutedText>
                <NewRoutineMenu
                  templates={ROUTINE_TEMPLATES}
                  disabled={!canCreateRoutine}
                  onPick={(draft) => setEditor({ mode: "create", draft })}
                />
              </div>
              {data.routines.map((routine) => (
                <RoutineRow
                  key={routine.id}
                  routine={routine}
                  accountTimezone={data.timezone}
                  maxEmailRunsPerDay={data.maxEmailRunsPerDay}
                  chatAppNames={chatAppNames}
                  canUseRoutines={canUseRoutines}
                  onEdit={() => setEditor({ mode: "edit", routine })}
                  onView={() => setViewedRoutine(routine)}
                  onChanged={() => mutate()}
                />
              ))}
            </Card>
          ) : (
            <RoutineTemplates
              templates={ROUTINE_TEMPLATES}
              description="On a schedule you choose, or when a matching email arrives, AI goes through your inbox and calendar and tells you only what you need."
              disabled={!canUseRoutines}
              onPick={(draft) => setEditor({ mode: "create", draft })}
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
          maxEmailRunsPerDay={data.maxEmailRunsPerDay}
          chatAppNames={chatAppNames}
          canUseChatApps={canUseChatApps}
          onClose={() => setEditor(null)}
          onSaved={() => {
            setEditor(null);
            mutate();
          }}
        />
      )}
      {viewedRoutine && (
        <OrganizationRoutineDialog
          routine={viewedRoutine}
          chatAppNames={chatAppNames}
          onClose={() => setViewedRoutine(null)}
        />
      )}
    </div>
  );
}

function RoutineRow({
  routine,
  accountTimezone,
  maxEmailRunsPerDay,
  chatAppNames,
  canUseRoutines,
  onEdit,
  onView,
  onChanged,
}: {
  routine: Routine;
  accountTimezone: string;
  maxEmailRunsPerDay: number;
  chatAppNames: string[];
  canUseRoutines: boolean;
  onEdit: () => void;
  onView: () => void;
  onChanged: () => void;
}) {
  const { emailAccountId } = useAccount();
  const { organizationRoutine } = routine;

  const { execute: toggleOwn, isExecuting: isTogglingOwn } = useAction(
    updateRoutineAction.bind(null, emailAccountId),
    {
      onSuccess: () => onChanged(),
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
        onChanged();
      },
    },
  );
  const {
    execute: toggleOrganizationRoutine,
    isExecuting: isTogglingOrganizationRoutine,
  } = useAction(
    setMemberOrganizationRoutineEnabledAction.bind(null, emailAccountId),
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
          description: `Running ${routine.name}${routine.trigger === "email" ? " on the latest matching email" : ""}. The result will be in its chat within a minute or two.`,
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
  const toggleBlockedReason = getToggleBlockedReason(routine, canUseRoutines);

  return (
    <Item className="rounded-none border-0 border-b last:border-b-0 max-sm:flex-col max-sm:items-start">
      <ItemContent>
        <ItemTitle className="flex-wrap">
          {routine.name}
          {organizationRoutine && <Badge color="blue">Organization</Badge>}
        </ItemTitle>
        <ItemDescription className="line-clamp-4">
          {routine.scheduleDescription ?? getEmailTriggerText(routine)} ·{" "}
          {getDeliveryText(routine, chatAppNames)}
        </ItemDescription>
        <ItemDescription className="line-clamp-4 text-xs">
          {getStatusText({ routine, isRunning, maxEmailRunsPerDay })}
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
          disabled={
            isTogglingOwn ||
            isTogglingOrganizationRoutine ||
            !!toggleBlockedReason
          }
          disabledTooltipText={toggleBlockedReason}
          onChange={(enabled) =>
            organizationRoutine
              ? toggleOrganizationRoutine({ routineId: routine.id, enabled })
              : toggleOwn({ id: routine.id, enabled })
          }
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
            {organizationRoutine ? (
              <DropdownMenuItem onClick={onView}>
                <EyeIcon className="mr-2 size-4" />
                View
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem onClick={onEdit}>
                <PenIcon className="mr-2 size-4" />
                Edit
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              disabled={
                !routine.enabled || !canUseRoutines || isRunning || isStarting
              }
              onClick={() => runNow({ id: routine.id })}
            >
              <PlayIcon className="mr-2 size-4" />
              Run now
            </DropdownMenuItem>
            {!organizationRoutine && (
              <>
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
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </ItemActions>
    </Item>
  );
}

function OrganizationRoutineDialog({
  routine,
  chatAppNames,
  onClose,
}: {
  routine: Routine;
  chatAppNames: string[];
  onClose: () => void;
}) {
  const details = [
    {
      label: "Instructions",
      value: routine.prompt ?? "A general check of what needs your attention.",
    },
    { label: "Schedule", value: routine.scheduleDescription },
    { label: "Sent to", value: getDeliveryText(routine, chatAppNames) },
  ];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{routine.name}</DialogTitle>
          <DialogDescription>
            Your organization manages this routine. You can turn it on or off,
            and only you can see its results.
          </DialogDescription>
        </DialogHeader>
        <dl className="space-y-4 text-sm">
          {details.map(({ label, value }) => (
            <div key={label} className="space-y-1">
              <dt className="font-medium">{label}</dt>
              <dd className="whitespace-pre-wrap text-muted-foreground">
                {value}
              </dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}

function getToggleBlockedReason(routine: Routine, canUseRoutines: boolean) {
  if (routine.organizationRoutine?.enabled === false) {
    return "Disabled by your organization";
  }
  if (!routine.enabled && !canUseRoutines) return "Upgrade to turn routines on";
}

function getEmailTriggerText({
  emailFrom,
  emailSubject,
  emailCondition,
}: Routine) {
  return [
    "When an email arrives",
    emailFrom && `from ${emailFrom}`,
    emailSubject && `with “${emailSubject}” in the subject`,
    emailCondition && `that meets “${emailCondition}”`,
  ]
    .filter(Boolean)
    .join(" ");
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

function getStatusText({
  routine,
  isRunning,
  maxEmailRunsPerDay,
}: {
  routine: Routine;
  isRunning: boolean;
  maxEmailRunsPerDay: number;
}) {
  if (isRunning) return "Running now…";

  const lastRunText = getLastRunText(routine);
  if (!routine.enabled) {
    return lastRunText ? `Off · ${lastRunText}` : "Off";
  }

  const formatTime = (date: Date) =>
    formatInUserTimezone(
      new Date(date),
      routine.timezone,
      "EEE, MMM d 'at' h:mm a",
    );
  const { nextRunAt, emailRunLimitEndsAt } = routine;
  const texts = [
    nextRunAt && `Next ${formatTime(nextRunAt)}`,
    emailRunLimitEndsAt &&
      `Reached ${maxEmailRunsPerDay} runs in 24 hours. New emails are skipped until ${formatTime(emailRunLimitEndsAt)}`,
    lastRunText,
  ].filter(Boolean);
  return texts.join(" · ") || "Hasn't run yet";
}

function getLastRunText({ lastRun, trigger }: Routine) {
  if (!lastRun) return null;

  const when = formatDistanceToNow(new Date(lastRun.at), { addSuffix: true });

  switch (lastRun.status) {
    case AutomationJobRunStatus.SENT:
      return `Last ran ${when}`;
    case AutomationJobRunStatus.SKIPPED:
      return `Skipped ${when}${lastRun.skipReason ? `: ${lastRun.skipReason}` : ""}`;
    case AutomationJobRunStatus.FAILED:
      return trigger === "email"
        ? `Failed ${when}. The next matching email starts it again.`
        : `Failed ${when}. It will try again at the next run.`;
    default:
      return null;
  }
}
