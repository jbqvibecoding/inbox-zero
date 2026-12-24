"use client";

import { useState } from "react";
import { useAction } from "next-safe-action/hooks";
import { MoreHorizontalIcon, PenIcon, Trash2Icon } from "lucide-react";
import type { OrganizationRoutinesResponse } from "@/app/api/organizations/[organizationId]/routines/route";
import {
  OrgRoutineDialog,
  type OrgRoutineEditorState,
} from "@/app/(app)/organization/[organizationId]/routines/OrgRoutineDialog";
import { AccessDenied } from "@/components/AccessDenied";
import { Loading } from "@/components/Loading";
import { LoadingContent } from "@/components/LoadingContent";
import {
  NewRoutineMenu,
  type RoutineDraft,
  RoutineTemplates,
} from "@/components/routines/RoutineTemplates";
import { toastError, toastSuccess } from "@/components/Toast";
import { Toggle } from "@/components/Toggle";
import { MutedText, TypographyH3 } from "@/components/Typography";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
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
import { useOrganizationMembership } from "@/hooks/useOrganizationMembership";
import { useOrganizationRoutines } from "@/hooks/useOrganizationRoutines";
import {
  deleteOrganizationRoutineAction,
  setOrganizationRoutineEnabledAction,
} from "@/utils/actions/organization-routine";
import { SCHEDULED_ROUTINE_TEMPLATES } from "@/utils/automation-jobs/templates";
import { getActionErrorMessage } from "@/utils/error";
import { hasOrganizationAdminRole } from "@/utils/organizations/roles";
import { pluralize } from "@/utils/string";

type OrgRoutine = OrganizationRoutinesResponse["routines"][number];

export function OrgRoutines({ organizationId }: { organizationId: string }) {
  const { data: membership, isLoading: isLoadingMembership } =
    useOrganizationMembership();
  const { data, isLoading, error, mutate } =
    useOrganizationRoutines(organizationId);
  const [editor, setEditor] = useState<OrgRoutineEditorState | null>(null);

  if (isLoadingMembership) return <Loading />;

  if (!hasOrganizationAdminRole(membership?.role ?? "")) {
    return (
      <AccessDenied message="You don't have permission to manage organization routines. Only administrators can access this page." />
    );
  }

  const startFromDraft = (draft: RoutineDraft) =>
    setEditor({ mode: "create", draft });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4 max-sm:flex-col max-sm:items-start">
        <div>
          <TypographyH3>Organization routines</TypographyH3>
          <MutedText className="mt-1">
            Every member gets these AI briefings on their own inbox, calendar,
            and follow-ups, in their own timezone. Only they can see the
            results. Members need a paid plan, and can turn a routine off for
            themselves.
          </MutedText>
        </div>
        {!!data?.routines.length && (
          <div className="shrink-0">
            <NewRoutineMenu
              templates={SCHEDULED_ROUTINE_TEMPLATES}
              disabled={data.routines.length >= data.maxRoutines}
              onPick={startFromDraft}
            />
          </div>
        )}
      </div>

      <LoadingContent loading={isLoading} error={error}>
        {data &&
          (data.routines.length > 0 ? (
            <Card>
              {data.routines.map((routine) => (
                <OrgRoutineRow
                  key={routine.id}
                  organizationId={organizationId}
                  routine={routine}
                  memberCount={data.memberCount}
                  onEdit={() => setEditor({ mode: "edit", routine })}
                  onChanged={() => mutate()}
                />
              ))}
            </Card>
          ) : (
            <RoutineTemplates
              templates={SCHEDULED_ROUTINE_TEMPLATES}
              description="On a schedule you choose, AI tells each member only what needs them."
              disabled={false}
              onPick={startFromDraft}
            />
          ))}
      </LoadingContent>

      {editor && (
        <OrgRoutineDialog
          // Remount for each routine so the form starts from its values.
          key={editor.mode === "edit" ? editor.routine.id : "new"}
          organizationId={organizationId}
          state={editor}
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

function OrgRoutineRow({
  organizationId,
  routine,
  memberCount,
  onEdit,
  onChanged,
}: {
  organizationId: string;
  routine: OrgRoutine;
  memberCount: number;
  onEdit: () => void;
  onChanged: () => void;
}) {
  const { execute: toggle, isExecuting: isToggling } = useAction(
    setOrganizationRoutineEnabledAction,
    {
      onSuccess: () => onChanged(),
      onError: (error) => {
        toastError({ description: getActionErrorMessage(error.error) });
        onChanged();
      },
    },
  );
  const { execute: remove } = useAction(deleteOrganizationRoutineAction, {
    onSuccess: () => {
      toastSuccess({ description: "Routine deleted" });
      onChanged();
    },
    onError: (error) => {
      toastError({ description: getActionErrorMessage(error.error) });
    },
  });

  return (
    <Item className="rounded-none border-0 border-b last:border-b-0 max-sm:flex-col max-sm:items-start">
      <ItemContent>
        <ItemTitle>{routine.name}</ItemTitle>
        <ItemDescription>
          {routine.scheduleDescription} · {getDeliveryText(routine)}
        </ItemDescription>
        <ItemDescription className="text-xs">
          {routine.enabled
            ? `On for ${routine.onForMembers} of ${memberCount} ${pluralize(memberCount, "member")}`
            : "Off for everyone"}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Toggle
          name={`organization-routine-${routine.id}`}
          ariaLabel={`${routine.name} on`}
          enabled={routine.enabled}
          disabled={isToggling}
          onChange={(enabled) =>
            toggle({
              organizationId,
              organizationRoutineId: routine.id,
              enabled,
            })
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
            <DropdownMenuItem onClick={onEdit}>
              <PenIcon className="mr-2 size-4" />
              Edit
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => {
                if (
                  confirm(
                    `Delete the "${routine.name}" routine for all organization members? Results they already have stay in their chats.`,
                  )
                ) {
                  remove({
                    organizationId,
                    organizationRoutineId: routine.id,
                  });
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

function getDeliveryText({ sendEmail, sendToChat }: OrgRoutine) {
  if (sendEmail && sendToChat) return "Email and chat apps";
  if (sendEmail) return "Email";
  if (sendToChat) return "Chat apps";
  return "Saved to its chat only";
}
