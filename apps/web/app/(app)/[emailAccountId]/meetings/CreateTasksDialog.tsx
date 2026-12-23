"use client";

import { type ChangeEvent, useState } from "react";
import { useAction } from "next-safe-action/hooks";
import {
  type MeetingTask,
  MeetingTaskState,
} from "@/app/(app)/[emailAccountId]/meetings/MeetingTaskState";
import { ConnectIntegrationButton } from "@/components/ConnectIntegrationButton";
import { ErrorMessage } from "@/components/Input";
import { LoadingContent } from "@/components/LoadingContent";
import { toastError, toastSuccess } from "@/components/Toast";
import { MutedText } from "@/components/Typography";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AutosizeTextarea } from "@/components/ui/textarea";
import { MeetingTaskStatus } from "@/generated/prisma/enums";
import { useIntegrationArgOptions } from "@/hooks/useIntegrationArgOptions";
import { useIntegrations } from "@/hooks/useIntegrations";
import { useProductAnalytics } from "@/hooks/useProductAnalytics";
import { useAccount } from "@/providers/EmailAccountProvider";
import { createMeetingTasksAction } from "@/utils/actions/meeting-recorder";
import { MAX_MEETING_TASK_TITLE_LENGTH } from "@/utils/actions/meeting-recorder.validation";
import type { MeetingSummary } from "@/utils/ai/meeting-recorder/summarize-meeting";
import { getActionErrorMessage } from "@/utils/error";
import {
  getTaskDestinationArg,
  INTEGRATION_TOOL_SPECS,
  type IntegrationToolSpec,
} from "@/utils/mcp/tool-specs";
import { pluralize } from "@/utils/string";

type MeetingTasksProps = {
  meetingId: string;
  actionItems: MeetingSummary["actionItems"];
  tasks: MeetingTask[];
  onCreated: () => Promise<unknown>;
};

export function CreateTasksDialog(props: MeetingTasksProps) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <Dialog open={isOpen} onOpenChange={setIsOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          Create tasks
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh]">
        <DialogHeader>
          <DialogTitle>Create tasks</DialogTitle>
          <DialogDescription>
            Add these action items to one of your apps. Each task says which
            meeting it came from.
          </DialogDescription>
        </DialogHeader>
        <CreateTasksForm {...props} onClose={() => setIsOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function CreateTasksForm(props: MeetingTasksProps & { onClose: () => void }) {
  const { data, isLoading, error } = useIntegrations();
  const [chosenApp, setChosenApp] = useState<string>();
  // Kept here so they survive a change of app
  const [titles, setTitles] = useState<Record<number, string>>({});

  const apps = INTEGRATION_TOOL_SPECS.flatMap((spec) => {
    const integration = data?.integrations.find(
      (candidate) => candidate.name === spec.integration,
    );
    if (!integration) return [];
    return {
      spec,
      integration,
      isConnected: !!integration.connection?.isActive,
    };
  });
  const app =
    apps.find(({ integration }) => integration.name === chosenApp) ??
    apps.find(
      ({ integration, isConnected }) => isConnected && !integration.isReadOnly,
    ) ??
    apps.find(({ isConnected }) => isConnected) ??
    apps[0];

  return (
    <LoadingContent loading={isLoading} error={error}>
      {app && (
        <div className="min-w-0 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="task-app">Create in</Label>
            <Select value={app.integration.name} onValueChange={setChosenApp}>
              <SelectTrigger id="task-app">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {apps.map(({ integration }) => (
                  <SelectItem key={integration.name} value={integration.name}>
                    {integration.displayName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {app.isConnected && !app.integration.isReadOnly ? (
            <TaskFields
              {...props}
              key={app.integration.name}
              spec={app.spec}
              appName={app.integration.displayName}
              titles={titles}
              onTitleChange={(index, title) =>
                setTitles((current) => ({ ...current, [index]: title }))
              }
            />
          ) : (
            <div className="space-y-3">
              <MutedText>
                {app.isConnected
                  ? `${app.integration.displayName} doesn't allow changes yet. Allow them to create tasks there.`
                  : `${app.integration.displayName} isn't connected. Connect it to create tasks there.`}
              </MutedText>
              <ConnectIntegrationButton
                integration={app.integration}
                openInNewTab
              />
            </div>
          )}
        </div>
      )}
    </LoadingContent>
  );
}

function TaskFields({
  meetingId,
  actionItems,
  tasks,
  onCreated,
  onClose,
  spec,
  appName,
  titles,
  onTitleChange,
}: MeetingTasksProps & {
  onClose: () => void;
  spec: IntegrationToolSpec;
  appName: string;
  titles: Record<number, string>;
  onTitleChange: (index: number, title: string) => void;
}) {
  const { emailAccountId } = useAccount();
  const analytics = useProductAnalytics();
  const [chosenDestination, setChosenDestination] = useState<string>();
  const [ticks, setTicks] = useState<Record<number, boolean>>({});

  const destinationArg = getTaskDestinationArg(spec);
  const {
    options,
    isLoading: isLoadingOptions,
    error: optionsError,
  } = useIntegrationArgOptions({
    integration: spec.integration,
    tool: spec.tool,
    arg: destinationArg,
  });
  const onlyOption = options.length === 1 ? options[0]?.value : undefined;
  const destination =
    chosenDestination ?? destinationArg?.defaultValue ?? onlyOption ?? "";

  const { execute, isExecuting, result } = useAction(
    createMeetingTasksAction.bind(null, emailAccountId),
    {
      onSuccess: async ({ data }) => {
        const createdCount = data.filter(({ isCreated }) => isCreated).length;
        if (createdCount) {
          analytics.captureAction("meeting_recorder_tasks_created", {
            integration: spec.integration,
            count: createdCount,
          });
          toastSuccess({
            description: `Created ${createdCount} ${pluralize(createdCount, "task")} in ${appName}`,
          });
        }
        await onCreated();
        if (createdCount === data.length) onClose();
      },
      onError: ({ error }) => {
        toastError({
          description: getActionErrorMessage(error, {
            prefix: "Failed to create the tasks",
          }),
        });
      },
    },
  );

  const rows = actionItems.map((item, index) => {
    const task = tasks.find(
      (candidate) =>
        candidate.actionItemIndex === index &&
        candidate.integrationName === spec.integration,
    );
    const canCreate = !task || task.status === MeetingTaskStatus.UNKNOWN;
    const failed = result.data?.some(
      (created) => created.index === index && !created.isCreated,
    );

    return {
      index,
      item,
      task,
      canCreate,
      hasFailed: failed && !task,
      title:
        titles[index] ??
        item.description.slice(0, MAX_MEETING_TASK_TITLE_LENGTH),
      isTicked: canCreate && (ticks[index] ?? !task),
    };
  });
  const tickedRows = rows.filter(({ isTicked }) => isTicked);

  return (
    <div className="space-y-4">
      {destinationArg && (
        <div className="space-y-2">
          <Label htmlFor="task-destination">{destinationArg.label}</Label>
          <LoadingContent loading={isLoadingOptions} error={optionsError}>
            <Select value={destination} onValueChange={setChosenDestination}>
              <SelectTrigger id="task-destination">
                <SelectValue
                  placeholder={`Choose a ${destinationArg.label.toLowerCase()}`}
                />
              </SelectTrigger>
              <SelectContent>
                {options.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </LoadingContent>
        </div>
      )}

      <ul className="space-y-3">
        {rows.map(({ index, item, task, canCreate, hasFailed, ...row }) => (
          <li key={index} className="flex items-start gap-3">
            <Checkbox
              className="mt-2.5"
              aria-label={`Create a task for "${item.description}"`}
              checked={canCreate ? row.isTicked : true}
              disabled={!canCreate || isExecuting}
              onCheckedChange={(checked) =>
                setTicks((current) => ({
                  ...current,
                  [index]: checked === true,
                }))
              }
            />
            <div className="min-w-0 flex-1 space-y-1">
              <AutosizeTextarea
                aria-label={`Title for "${item.description}"`}
                value={row.title}
                maxLength={MAX_MEETING_TASK_TITLE_LENGTH}
                disabled={!row.isTicked || isExecuting}
                onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                  onTitleChange(index, event.target.value)
                }
              />
              {item.owner && (
                <MutedText className="text-xs">Owner: {item.owner}</MutedText>
              )}
              {task && <MeetingTaskState task={task} />}
              {hasFailed && (
                <ErrorMessage
                  message={`${appName} couldn't create this task. Try again.`}
                />
              )}
            </div>
          </li>
        ))}
      </ul>

      <DialogFooter className="gap-2 sm:gap-0">
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="button"
          loading={isExecuting}
          disabled={isExecuting || !tickedRows.length || !destination}
          onClick={() =>
            execute({
              meetingId,
              integration: spec.integration,
              destination,
              items: tickedRows.map(({ index, item, title }) => ({
                index,
                title: title.trim() || item.description,
              })),
            })
          }
        >
          {tickedRows.length
            ? `Create ${tickedRows.length} ${pluralize(tickedRows.length, "task")}`
            : "Create tasks"}
        </Button>
      </DialogFooter>
    </div>
  );
}
