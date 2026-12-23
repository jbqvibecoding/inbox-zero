"use client";

import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useAction } from "next-safe-action/hooks";
import type { GetRoutinesResponse } from "@/app/api/user/routines/route";
import {
  RoutineDeliveryFields,
  RoutineScheduleFields,
  RoutineTextFields,
} from "@/components/routines/RoutineFormFields";
import type { RoutineDraft } from "@/components/routines/RoutineTemplates";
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
import { ROUTINE_WEEKDAYS } from "@/utils/automation-jobs/schedule";
import { getActionErrorMessage } from "@/utils/error";

type Routine = GetRoutinesResponse["routines"][number];

export type RoutineEditorState =
  | { mode: "create"; draft: RoutineDraft }
  | { mode: "edit"; routine: Routine };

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
  // Kept for a routine already sending to chat, so it can be turned off.
  const hasChatAppsChoice = canUseChatApps || !!routine?.sendToChat;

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
          <RoutineTextFields register={register} errors={errors} />

          {isEditingSchedule ? (
            <RoutineScheduleFields
              control={control}
              errors={errors}
              timezoneNote={
                isPinnedToOtherTimezone
                  ? `Runs on ${routine.timezone} time. A new day or time moves it to your timezone, ${timezone}.`
                  : `Times are in your timezone, ${timezone}.`
              }
            />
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

          <RoutineDeliveryFields
            control={control}
            note="Every result is saved to the routine's own chat, where you can ask about it."
            emailDescription={userEmail}
            chatAppsDescription={
              hasChatAppsChoice ? getChatAppsDescription(chatAppNames) : null
            }
          />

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

function getChatAppsDescription(chatAppNames: string[]) {
  return (
    chatAppNames.join(", ") ||
    "Turn on Routines for a chat app on this tab first."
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
