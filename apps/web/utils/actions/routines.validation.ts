import { z } from "zod";
import { isInvalidStaticFromValue } from "@/utils/ai/rule/rule-condition-descriptions";
import {
  ROUTINE_DAYS,
  ROUTINE_TIME_PATTERN,
} from "@/utils/automation-jobs/schedule";
import { splitEmailPatterns } from "@/utils/rule/email-from-pattern";

const NO_DAYS_ERROR = "Choose at least one day";
const INVALID_SENDERS_ERROR =
  "Use addresses or domains, such as jane@example.com, @acme.com.";

const routineFields = {
  name: z.string().trim().min(1, "Enter a name").max(100),
  prompt: z.string().max(4000).nullish(),
  time: z.string().regex(ROUTINE_TIME_PATTERN, "Choose a time"),
  sendEmail: z.boolean(),
  sendToChat: z.boolean(),
};
const routineTrigger = z.enum(["schedule", "email"]);
const routineDays = z.array(z.enum(ROUTINE_DAYS));
const emailFilterFields = {
  emailFrom: z.string().max(1000).nullish(),
  emailSubject: z.string().max(200).nullish(),
  emailCondition: z.string().max(500).nullish(),
};

export const scheduledRoutineBody = z.object({
  ...routineFields,
  days: routineDays.min(1, NO_DAYS_ERROR),
});

export const createRoutineBody = z
  .object({
    ...routineFields,
    trigger: routineTrigger,
    days: routineDays,
    ...emailFilterFields,
  })
  // The form keeps what was entered for the other trigger, so only the fields
  // of the chosen one count.
  .superRefine((routine, ctx) => {
    if (routine.trigger === "schedule") {
      if (routine.days.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["days"],
          message: NO_DAYS_ERROR,
        });
      }
      return;
    }

    const { emailFrom, emailSubject, emailCondition } = routine;
    if (
      !emailFrom?.trim() &&
      !emailSubject?.trim() &&
      !emailCondition?.trim()
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["emailFrom"],
        message:
          "Fill in at least one, so the routine doesn't run on every email.",
      });
    }
    if (!hasOnlyAddressesOrDomains(emailFrom)) {
      ctx.addIssue({
        code: "custom",
        path: ["emailFrom"],
        message: INVALID_SENDERS_ERROR,
      });
    }
  });
export type CreateRoutineBody = z.infer<typeof createRoutineBody>;

export const updateRoutineBody = z.object({
  id: z.string().min(1),
  enabled: z.boolean().optional(),
  name: routineFields.name.optional(),
  prompt: routineFields.prompt,
  trigger: routineTrigger.optional(),
  days: scheduledRoutineBody.shape.days.optional(),
  time: routineFields.time.optional(),
  ...emailFilterFields,
  emailFrom: emailFilterFields.emailFrom.refine(
    hasOnlyAddressesOrDomains,
    INVALID_SENDERS_ERROR,
  ),
  sendEmail: z.boolean().optional(),
  sendToChat: z.boolean().optional(),
});

export const routineIdBody = z.object({ id: z.string().min(1) });

function hasOnlyAddressesOrDomains(senders: string | null | undefined) {
  return splitEmailPatterns(senders ?? "").every(
    (sender) => !/\s/.test(sender) && !isInvalidStaticFromValue(sender),
  );
}
