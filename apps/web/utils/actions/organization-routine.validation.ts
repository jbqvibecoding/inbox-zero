import { z } from "zod";
import { scheduledRoutineBody } from "@/utils/actions/routines.validation";

export const createOrganizationRoutineBody = scheduledRoutineBody.extend({
  organizationId: z.string(),
});

const organizationRoutineIdBody = z.object({
  organizationId: z.string(),
  organizationRoutineId: z.string(),
});

export const updateOrganizationRoutineBody = scheduledRoutineBody.extend(
  organizationRoutineIdBody.shape,
);

export const deleteOrganizationRoutineBody = organizationRoutineIdBody;

export const setOrganizationRoutineEnabledBody =
  organizationRoutineIdBody.extend({ enabled: z.boolean() });

export const setMemberOrganizationRoutineEnabledBody = z.object({
  routineId: z.string(),
  enabled: z.boolean(),
});
