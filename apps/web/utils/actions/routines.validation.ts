import { z } from "zod";
import {
  ROUTINE_DAYS,
  ROUTINE_TIME_PATTERN,
} from "@/utils/automation-jobs/schedule";

const routineFields = {
  name: z.string().trim().min(1, "Enter a name").max(100),
  prompt: z.string().max(4000).nullish(),
  days: z.array(z.enum(ROUTINE_DAYS)).min(1, "Choose at least one day"),
  time: z.string().regex(ROUTINE_TIME_PATTERN, "Choose a time"),
  sendEmail: z.boolean(),
  sendToChat: z.boolean(),
};

export const createRoutineBody = z
  .object(routineFields)
  .refine((routine) => routine.sendEmail || routine.sendToChat, {
    message: "Choose email, chat apps, or both",
    path: ["sendToChat"],
  });
export type CreateRoutineBody = z.infer<typeof createRoutineBody>;

export const updateRoutineBody = z.object({
  id: z.string().min(1),
  enabled: z.boolean().optional(),
  name: routineFields.name.optional(),
  prompt: routineFields.prompt,
  days: routineFields.days.optional(),
  time: routineFields.time.optional(),
  sendEmail: z.boolean().optional(),
  sendToChat: z.boolean().optional(),
});
export type UpdateRoutineBody = z.infer<typeof updateRoutineBody>;

export const routineIdBody = z.object({ id: z.string().min(1) });
