"use client";

import {
  type Control,
  Controller,
  type FieldErrors,
  type UseFormRegister,
} from "react-hook-form";
import { ErrorMessage, ExplainText, Input } from "@/components/Input";
import { TimePicker } from "@/components/TimePicker";
import { Toggle } from "@/components/Toggle";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Label } from "@/components/ui/label";
import type { CreateRoutineBody } from "@/utils/actions/routines.validation";
import type { RoutineDay } from "@/utils/automation-jobs/schedule";

const DAY_CHIPS: Array<{ day: RoutineDay; label: string }> = [
  { day: "mon", label: "Mon" },
  { day: "tue", label: "Tue" },
  { day: "wed", label: "Wed" },
  { day: "thu", label: "Thu" },
  { day: "fri", label: "Fri" },
  { day: "sat", label: "Sat" },
  { day: "sun", label: "Sun" },
];

const INSTRUCTIONS_TEXT = {
  schedule: {
    placeholder: "Tell me what needs my attention right now.",
    explainText:
      "What should this routine look for? Leave empty for a general check of what needs attention.",
  },
  email: {
    placeholder:
      "Tell me who this is from, what they want, and what I should do next.",
    explainText:
      "What should this routine tell you about the email? Leave empty for who it's from, what they want, and what to do next.",
  },
};

export function RoutineTextFields({
  trigger,
  register,
  errors,
}: {
  trigger: CreateRoutineBody["trigger"];
  register: UseFormRegister<CreateRoutineBody>;
  errors: FieldErrors<CreateRoutineBody>;
}) {
  return (
    <>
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
        {...INSTRUCTIONS_TEXT[trigger]}
        registerProps={register("prompt")}
        error={errors.prompt}
      />
    </>
  );
}

export function RoutineScheduleFields({
  control,
  errors,
  timezoneNote,
}: {
  control: Control<CreateRoutineBody>;
  errors: FieldErrors<CreateRoutineBody>;
  timezoneNote: string;
}) {
  return (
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
        {errors.days?.message && <ErrorMessage message={errors.days.message} />}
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
      {errors.time?.message && <ErrorMessage message={errors.time.message} />}
      <ExplainText>{timezoneNote}</ExplainText>
    </div>
  );
}

export function RoutineDeliveryFields({
  control,
  note,
  emailDescription,
  chatAppsDescription,
}: {
  control: Control<CreateRoutineBody>;
  note: string;
  emailDescription: string;
  /** Null when there are no chat apps to choose. */
  chatAppsDescription: string | null;
}) {
  return (
    <div className="space-y-2">
      <Label>Also send to</Label>
      <ExplainText>{note}</ExplainText>
      <div className="rounded-md border">
        <Controller
          name="sendEmail"
          control={control}
          render={({ field }) => (
            <Item size="sm">
              <ItemContent>
                <ItemTitle>Email</ItemTitle>
                <ItemDescription>{emailDescription}</ItemDescription>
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
        {chatAppsDescription !== null && (
          <Controller
            name="sendToChat"
            control={control}
            render={({ field }) => (
              <Item size="sm" className="border-t">
                <ItemContent>
                  <ItemTitle>Chat apps</ItemTitle>
                  <ItemDescription>{chatAppsDescription}</ItemDescription>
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
  );
}
