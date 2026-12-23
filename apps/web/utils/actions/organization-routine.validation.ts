import { z } from "zod";
import { createRoutineBody } from "@/utils/actions/routines.validation";

export const createOrganizationRoutineBody = createRoutineBody.extend({
  organizationId: z.string(),
});

const organizationRoutineIdBody = z.object({
  organizationId: z.string(),
  organizationRoutineId: z.string(),
});

export const updateOrganizationRoutineBody = createRoutineBody.extend(
  organizationRoutineIdBody.shape,
);

export const deleteOrganizationRoutineBody = organizationRoutineIdBody;

export const setOrganizationRoutineEnabledBody =
  organizationRoutineIdBody.extend({ enabled: z.boolean() });

export const setMemberOrganizationRoutineEnabledBody = z.object({
  routineId: z.string(),
  enabled: z.boolean(),
});
