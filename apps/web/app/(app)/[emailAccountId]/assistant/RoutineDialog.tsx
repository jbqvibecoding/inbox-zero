"use client";

import { useState } from "react";
import {
  type Control,
  Controller,
  type FieldErrors,
  useForm,
  type UseFormRegister,
  useWatch,
} from "react-hook-form";
import { Label as RadioGroupLabel, Radio, RadioGroup } from "@headlessui/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { ClockIcon, MailIcon } from "lucide-react";
import { useAction } from "next-safe-action/hooks";
import type { GetRoutinesResponse } from "@/app/api/user/routines/route";
import { ExplainText, Input } from "@/components/Input";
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

const TRIGGERS = [
  { value: "schedule", label: "On a schedule", Icon: ClockIcon },
  { value: "email", label: "When an email arrives", Icon: MailIcon },
] as const;

const DESCRIPTIONS = {
  schedule:
    "On schedule, AI reviews your inbox, calendar, and follow-ups and tells you only what needs your attention.",
  email:
    "When a matching email arrives, AI reads it and your history with the sender, then follows your instructions.",
};

export type RoutineEditorState =
  | { mode: "create"; draft: RoutineDraft }
  | { mode: "edit"; routine: Routine };

export function RoutineDialog({
  state,
  timezone,
  maxEmailRunsPerDay,
  chatAppNames,
  canUseChatApps,
  onClose,
  onSaved,
}: {
  state: RoutineEditorState;
  timezone: string;
  maxEmailRunsPerDay: number;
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
    !routine?.scheduleDescription || !!routine.schedule,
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
  const trigger = useWatch({ control, name: "trigger" });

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

    const changes = {
      id: routine.id,
      name: values.name,
      prompt: values.prompt,
      trigger: values.trigger,
      sendEmail: values.sendEmail,
      sendToChat: values.sendToChat,
    };
    if (values.trigger === "email") {
      const { emailFrom, emailSubject, emailCondition } = values;
      update({ ...changes, emailFrom, emailSubject, emailCondition });
      return;
    }

    // Only a schedule the user changed is sent, so saving a rename doesn't
    // move a routine that runs on another clock to the account timezone.
    const scheduleChanged =
      isEditingSchedule &&
      (!routine.schedule || !!dirtyFields.days || !!dirtyFields.time);

    update({
      ...changes,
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
          <DialogDescription>{DESCRIPTIONS[trigger]}</DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
          <RoutineTextFields
            trigger={trigger}
            register={register}
            errors={errors}
          />
          <RoutineTriggerField control={control} />

          {trigger === "email" && (
            <RoutineEmailFields
              register={register}
              errors={errors}
              maxRunsPerDay={maxEmailRunsPerDay}
            />
          )}
          {trigger === "schedule" && isEditingSchedule && (
            <RoutineScheduleFields
              control={control}
              errors={errors}
              timezoneNote={
                isPinnedToOtherTimezone
                  ? `Runs on ${routine.timezone} time. A new day or time moves it to your timezone, ${timezone}.`
                  : `Times are in your timezone, ${timezone}.`
              }
            />
          )}
          {trigger === "schedule" && !isEditingSchedule && (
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

function RoutineTriggerField({
  control,
}: {
  control: Control<CreateRoutineBody>;
}) {
  return (
    <Controller
      name="trigger"
      control={control}
      render={({ field }) => (
        <RadioGroup
          value={field.value}
          onChange={field.onChange}
          className="space-y-2"
        >
          <RadioGroupLabel className="text-sm font-medium leading-none">
            When to run
          </RadioGroupLabel>
          <div className="grid grid-cols-2 gap-2">
            {TRIGGERS.map(({ value, label, Icon }) => (
              <Radio
                key={value}
                value={value}
                className="flex cursor-pointer items-center gap-2 rounded-md border p-3 text-sm text-muted-foreground hover:bg-muted/50 focus:outline-none data-[checked]:border-primary data-[checked]:text-foreground data-[focus]:ring-2 data-[focus]:ring-ring"
              >
                <Icon className="size-4 shrink-0" />
                {label}
              </Radio>
            ))}
          </div>
        </RadioGroup>
      )}
    />
  );
}

function RoutineEmailFields({
  register,
  errors,
  maxRunsPerDay,
}: {
  register: UseFormRegister<CreateRoutineBody>;
  errors: FieldErrors<CreateRoutineBody>;
  maxRunsPerDay: number;
}) {
  // The "fill in at least one" error shows on From, so filling in another
  // field has to check From again.
  const recheckFrom = { deps: ["emailFrom" as const] };

  return (
    <div className="space-y-4">
      <Input
        type="text"
        name="emailFrom"
        label="From"
        placeholder="jane@example.com, @acme.com"
        explainText="Addresses or domains, separated by commas."
        registerProps={register("emailFrom")}
        error={errors.emailFrom}
      />
      <Input
        type="text"
        name="emailSubject"
        label="Subject contains"
        placeholder="renewal"
        registerProps={register("emailSubject", recheckFrom)}
        error={errors.emailSubject}
      />
      <Input
        type="text"
        name="emailCondition"
        label="Only if"
        placeholder="It's from a customer"
        explainText="AI checks this on each new email that passes the fields above."
        registerProps={register("emailCondition", recheckFrom)}
        error={errors.emailCondition}
      />
      <ExplainText>
        Runs for every matching email that reaches your inbox, replies included,
        up to {maxRunsPerDay} times in 24 hours.
      </ExplainText>
    </div>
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
      trigger: routine.trigger,
      days: routine.schedule?.days ?? ROUTINE_WEEKDAYS,
      time: routine.schedule?.time ?? "08:00",
      emailFrom: routine.emailFrom ?? "",
      emailSubject: routine.emailSubject ?? "",
      emailCondition: routine.emailCondition ?? "",
      sendEmail: routine.sendEmail,
      sendToChat: routine.sendToChat,
    };
  }

  return {
    ...state.draft,
    sendEmail: chatAppNames.length === 0,
    sendToChat: chatAppNames.length > 0,
  };
}
