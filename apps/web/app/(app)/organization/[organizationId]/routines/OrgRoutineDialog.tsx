"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useAction } from "next-safe-action/hooks";
import { useForm } from "react-hook-form";
import type { OrganizationRoutinesResponse } from "@/app/api/organizations/[organizationId]/routines/route";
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
import {
  createOrganizationRoutineAction,
  updateOrganizationRoutineAction,
} from "@/utils/actions/organization-routine";
import {
  type CreateRoutineBody,
  createRoutineBody,
} from "@/utils/actions/routines.validation";
import { ROUTINE_WEEKDAYS } from "@/utils/automation-jobs/schedule";
import { getActionErrorMessage } from "@/utils/error";

type OrgRoutine = OrganizationRoutinesResponse["routines"][number];

export type OrgRoutineEditorState =
  | { mode: "create"; draft: RoutineDraft }
  | { mode: "edit"; routine: OrgRoutine };

export function OrgRoutineDialog({
  organizationId,
  state,
  onClose,
  onSaved,
}: {
  organizationId: string;
  state: OrgRoutineEditorState;
  onClose: () => void;
  onSaved: () => void;
}) {
  const routine = state.mode === "edit" ? state.routine : null;

  const {
    register,
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<CreateRoutineBody>({
    resolver: zodResolver(createRoutineBody),
    defaultValues: getDefaultValues(state),
  });

  const { execute: create, isExecuting: isCreating } = useAction(
    createOrganizationRoutineAction,
    {
      onSuccess: () => {
        toastSuccess({ description: "Routine created for all members" });
        onSaved();
      },
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
      },
    },
  );
  const { execute: update, isExecuting: isUpdating } = useAction(
    updateOrganizationRoutineAction,
    {
      onSuccess: () => {
        toastSuccess({ description: "Routine saved for all members" });
        onSaved();
      },
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
      },
    },
  );

  const onSubmit = (values: CreateRoutineBody) => {
    if (routine) {
      update({ organizationId, organizationRoutineId: routine.id, ...values });
    } else {
      create({ organizationId, ...values });
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {routine ? "Edit organization routine" : "New organization routine"}
          </DialogTitle>
          <DialogDescription>
            On schedule, AI reviews each member's inbox, calendar, and
            follow-ups and tells them only what needs their attention.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
          <RoutineTextFields
            trigger="schedule"
            register={register}
            errors={errors}
          />
          <RoutineScheduleFields
            control={control}
            errors={errors}
            timezoneNote="Runs at this time in each member's own timezone."
          />
          <RoutineDeliveryFields
            control={control}
            note="Every result is saved to a chat only that member can see."
            emailDescription="To each member's own address"
            chatAppsDescription="To the apps each member has connected, if any"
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

function getDefaultValues(state: OrgRoutineEditorState): CreateRoutineBody {
  if (state.mode === "edit") {
    const { routine } = state;
    return {
      name: routine.name,
      prompt: routine.prompt ?? "",
      trigger: "schedule",
      days: routine.schedule?.days ?? ROUTINE_WEEKDAYS,
      time: routine.schedule?.time ?? "08:00",
      sendEmail: routine.sendEmail,
      sendToChat: routine.sendToChat,
    };
  }

  return { ...state.draft, sendEmail: true, sendToChat: false };
}
