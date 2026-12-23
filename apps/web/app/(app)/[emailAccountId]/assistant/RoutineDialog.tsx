"use client";

import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useAction } from "next-safe-action/hooks";
import type { GetRoutinesResponse } from "@/app/api/user/routines/route";
import { ErrorMessage, ExplainText, Input } from "@/components/Input";
import { TimePicker } from "@/components/TimePicker";
import { Toggle } from "@/components/Toggle";
import { toastError, toastSuccess } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Label } from "@/components/ui/label";
import { useAccount } from "@/providers/EmailAccountProvider";
import {
  createRoutineAction,
  updateRoutineAction,
} from "@/utils/actions/routines";
import {
  type CreateRoutineBody,
  createRoutineBody,
} from "@/utils/actions/routines.validation";
import {
  ROUTINE_WEEKDAYS,
  type RoutineDay,
} from "@/utils/automation-jobs/schedule";
import { getActionErrorMessage } from "@/utils/error";

type Routine = GetRoutinesResponse["routines"][number];

export type RoutineDraft = Pick<
  CreateRoutineBody,
  "name" | "prompt" | "days" | "time"
>;

export type RoutineEditorState =
  | { mode: "create"; draft: RoutineDraft }
  | { mode: "edit"; routine: Routine };

const DAY_CHIPS: Array<{ day: RoutineDay; label: string }> = [
  { day: "mon", label: "Mon" },
  { day: "tue", label: "Tue" },
  { day: "wed", label: "Wed" },
  { day: "thu", label: "Thu" },
  { day: "fri", label: "Fri" },
  { day: "sat", label: "Sat" },
  { day: "sun", label: "Sun" },
];

export function RoutineDialog({
  state,
  timezone,
  chatAppNames,
  canUseChatApps,
  onClose,
  onSaved,
}: {
  state: RoutineEditorState;
  timezone: string;
  chatAppNames: string[];
  canUseChatApps: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { emailAccountId, userEmail } = useAccount();
  const routine = state.mode === "edit" ? state.routine : null;
  // A schedule that isn't one time on a set of days, like a check-in that
  // ran twice a day, stays as it is until the user picks a new one.
  const [isEditingSchedule, setIsEditingSchedule] = useState(
    !routine || !!routine.schedule,
  );

  const {
    register,
    control,
    handleSubmit,
    setValue,
    formState: { errors, dirtyFields },
  } = useForm<CreateRoutineBody>({
    resolver: zodResolver(createRoutineBody),
    defaultValues: getDefaultValues(state, chatAppNames),
  });

  const { execute: create, isExecuting: isCreating } = useAction(
    createRoutineAction.bind(null, emailAccountId),
    {
      onSuccess: () => {
        toastSuccess({ description: "Routine created" });
        onSaved();
      },
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
      },
    },
  );
  const { execute: update, isExecuting: isUpdating } = useAction(
    updateRoutineAction.bind(null, emailAccountId),
    {
      onSuccess: () => {
        toastSuccess({ description: "Routine saved" });
        onSaved();
      },
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
      },
    },
  );

  const onSubmit = (values: CreateRoutineBody) => {
    if (!routine) {
      create(values);
      return;
    }

    // Only a schedule the user changed is sent, so saving a rename doesn't
    // move a routine that runs on another clock to the account timezone.
    const scheduleChanged =
      isEditingSchedule &&
      (!routine.schedule || !!dirtyFields.days || !!dirtyFields.time);

    update({
      id: routine.id,
      name: values.name,
      prompt: values.prompt,
      sendEmail: values.sendEmail,
      sendToChat: values.sendToChat,
      ...(scheduleChanged && { days: values.days, time: values.time }),
    });
  };

  const isPinnedToOtherTimezone = !!routine && routine.timezone !== timezone;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{routine ? "Edit routine" : "New routine"}</DialogTitle>
          <DialogDescription>
            On schedule, AI reviews your inbox, calendar, and follow-ups and
            tells you only what needs your attention.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
          <Input
            type="text"
            name="name"
            label="Name"
            registerProps={register("name")}
            error={errors.name}
          />

          <Input
            type="text"
            name="prompt"
            label="Instructions"
            autosizeTextarea
            rows={3}
            maxRows={8}
            placeholder="Tell me what needs my attention right now."
            explainText="What should this routine look for? Leave empty for a general check of what needs you."
            registerProps={register("prompt")}
            error={errors.prompt}
          />

          {isEditingSchedule ? (
            <div className="space-y-3">
              <div className="space-y-2">
                <Label>Days</Label>
                <Controller
                  name="days"
                  control={control}
                  render={({ field }) => (
                    <div className="flex flex-wrap gap-1.5">
                      {DAY_CHIPS.map(({ day, label }) => {
                        const selected = field.value.includes(day);
                        return (
                          <Button
                            key={day}
                            type="button"
                            size="xs-2"
                            variant={selected ? "default" : "outline"}
                            className="w-11"
                            aria-pressed={selected}
                            onClick={() =>
                              field.onChange(
                                selected
                                  ? field.value.filter((d) => d !== day)
                                  : [...field.value, day],
                              )
                            }
                          >
                            {label}
                          </Button>
                        );
                      })}
                    </div>
                  )}
                />
                {errors.days?.message && (
                  <ErrorMessage message={errors.days.message} />
                )}
              </div>
              <Controller
                name="time"
                control={control}
                render={({ field }) => (
                  <TimePicker
                    id="routine-time"
                    value={field.value}
                    onChange={field.onChange}
                  />
                )}
              />
              {errors.time?.message && (
                <ErrorMessage message={errors.time.message} />
              )}
              <ExplainText>
                {isPinnedToOtherTimezone
                  ? `Runs on ${routine.timezone} time. A new day or time moves it to your timezone, ${timezone}.`
                  : `Times are in your timezone, ${timezone}.`}
              </ExplainText>
            </div>
          ) : (
            <div className="space-y-2">
              <Label>Schedule</Label>
              <div className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm">
                <span>{routine?.scheduleDescription}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setValue("days", ROUTINE_WEEKDAYS, { shouldDirty: true });
                    setValue("time", "08:00", { shouldDirty: true });
                    setIsEditingSchedule(true);
                  }}
                >
                  Change
                </Button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            <Label>Also send to</Label>
            <ExplainText>
              Every result is saved to the routine's own chat, where you can ask
              about it.
            </ExplainText>
            <div className="rounded-md border">
              <Controller
                name="sendEmail"
                control={control}
                render={({ field }) => (
                  <Item size="sm">
                    <ItemContent>
                      <ItemTitle>Email</ItemTitle>
                      <ItemDescription>{userEmail}</ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <Toggle
                        name="sendEmail"
                        ariaLabel="Send by email"
                        enabled={field.value}
                        onChange={field.onChange}
                      />
                    </ItemActions>
                  </Item>
                )}
              />
              {/* Kept for a routine already sending to chat, so it can be turned off. */}
              {(canUseChatApps || routine?.sendToChat) && (
                <Controller
                  name="sendToChat"
                  control={control}
                  render={({ field }) => (
                    <Item size="sm" className="border-t">
                      <ItemContent>
                        <ItemTitle>Chat apps</ItemTitle>
                        <ItemDescription>
                          {chatAppNames.length > 0
                            ? chatAppNames.join(", ")
                            : "Turn on Routines for a chat app on this tab first."}
                        </ItemDescription>
                      </ItemContent>
                      <ItemActions>
                        <Toggle
                          name="sendToChat"
                          ariaLabel="Send to chat apps"
                          enabled={field.value}
                          onChange={field.onChange}
                        />
                      </ItemActions>
                    </Item>
                  )}
                />
              )}
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={isCreating || isUpdating}>
              {routine ? "Save" : "Create routine"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function getDefaultValues(
  state: RoutineEditorState,
  chatAppNames: string[],
): CreateRoutineBody {
  if (state.mode === "edit") {
    const { routine } = state;
    return {
      name: routine.name,
      prompt: routine.prompt ?? "",
      days: routine.schedule?.days ?? ROUTINE_WEEKDAYS,
      time: routine.schedule?.time ?? "08:00",
      sendEmail: routine.sendEmail,
      sendToChat: routine.sendToChat,
    };
  }

  return {
    ...state.draft,
    prompt: state.draft.prompt ?? "",
    sendEmail: chatAppNames.length === 0,
    sendToChat: chatAppNames.length > 0,
  };
}
