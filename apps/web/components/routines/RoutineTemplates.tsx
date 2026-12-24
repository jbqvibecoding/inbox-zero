"use client";

import { PlusIcon } from "lucide-react";
import { MutedText } from "@/components/Typography";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { CreateRoutineBody } from "@/utils/actions/routines.validation";
import { cn } from "@/utils";
import { ROUTINE_WEEKDAYS } from "@/utils/automation-jobs/schedule";
import type { RoutineTemplate } from "@/utils/automation-jobs/templates";

export type RoutineDraft = Omit<CreateRoutineBody, "sendEmail" | "sendToChat">;

const BLANK_DRAFT: RoutineDraft = {
  name: "",
  prompt: "",
  trigger: "schedule",
  days: ROUTINE_WEEKDAYS,
  time: "09:00",
  emailFrom: "",
  emailSubject: "",
  emailCondition: "",
};

type RoutineTemplatePickerProps = {
  templates: RoutineTemplate[];
  disabled: boolean;
  onPick: (draft: RoutineDraft) => void;
};

export function RoutineTemplates({
  templates,
  description,
  disabled,
  onPick,
}: RoutineTemplatePickerProps & { description: string }) {
  return (
    <Card>
      <CardContent className="space-y-4 p-4 sm:p-6">
        <div>
          <h3 className="font-semibold">Start with a routine</h3>
          <MutedText>{description}</MutedText>
        </div>
        <div
          className={cn(
            "grid gap-3",
            templates.length === 3 ? "md:grid-cols-3" : "md:grid-cols-2",
          )}
        >
          {templates.map((template) => (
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
                onClick={() => onPick(getRoutineDraft(template))}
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
          onClick={() => onPick(BLANK_DRAFT)}
        >
          <PlusIcon className="mr-2 size-4" />
          Start from scratch
        </Button>
      </CardContent>
    </Card>
  );
}

export function NewRoutineMenu({
  templates,
  disabled,
  onPick,
}: RoutineTemplatePickerProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" disabled={disabled}>
          <PlusIcon className="mr-2 size-4" />
          New routine
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {templates.map((template) => (
          <DropdownMenuItem
            key={template.id}
            onClick={() => onPick(getRoutineDraft(template))}
          >
            {template.name}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => onPick(BLANK_DRAFT)}>
          Start from scratch
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function getRoutineDraft(template: RoutineTemplate): RoutineDraft {
  const { id: _id, summary: _summary, ...fields } = template;
  return { ...BLANK_DRAFT, ...fields };
}
