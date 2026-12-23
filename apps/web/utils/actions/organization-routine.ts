"use server";

import {
  createOrganizationRoutineBody,
  deleteOrganizationRoutineBody,
  setMemberOrganizationRoutineEnabledBody,
  setOrganizationRoutineEnabledBody,
  updateOrganizationRoutineBody,
} from "@/utils/actions/organization-routine.validation";
import { actionClient, actionClientUser } from "@/utils/actions/safe-action";
import { getAuthorizedOrganizationAdminMembership } from "@/utils/organizations/access";
import {
  createOrganizationRoutine,
  deleteOrganizationRoutine,
  setMemberOrganizationRoutineEnabled,
  setOrganizationRoutineEnabled,
  updateOrganizationRoutine,
} from "@/utils/organizations/routines";

const UNAUTHORIZED_MESSAGE =
  "Only organization owners or admins can manage organization routines.";

export const createOrganizationRoutineAction = actionClientUser
  .metadata({ name: "createOrganizationRoutine" })
  .inputSchema(createOrganizationRoutineBody)
  .action(
    async ({
      ctx: { userId },
      parsedInput: { organizationId, ...routine },
    }) => {
      await getAuthorizedOrganizationAdminMembership({
        organizationId,
        userId,
        unauthorizedMessage: UNAUTHORIZED_MESSAGE,
      });

      await createOrganizationRoutine({ organizationId, routine });
    },
  );

export const updateOrganizationRoutineAction = actionClientUser
  .metadata({ name: "updateOrganizationRoutine" })
  .inputSchema(updateOrganizationRoutineBody)
  .action(
    async ({
      ctx: { userId },
      parsedInput: { organizationId, organizationRoutineId, ...routine },
    }) => {
      await getAuthorizedOrganizationAdminMembership({
        organizationId,
        userId,
        unauthorizedMessage: UNAUTHORIZED_MESSAGE,
      });

      await updateOrganizationRoutine({
        organizationId,
        organizationRoutineId,
        routine,
      });
    },
  );

export const deleteOrganizationRoutineAction = actionClientUser
  .metadata({ name: "deleteOrganizationRoutine" })
  .inputSchema(deleteOrganizationRoutineBody)
  .action(
    async ({
      ctx: { userId },
      parsedInput: { organizationId, organizationRoutineId },
    }) => {
      await getAuthorizedOrganizationAdminMembership({
        organizationId,
        userId,
        unauthorizedMessage: UNAUTHORIZED_MESSAGE,
      });

      await deleteOrganizationRoutine({
        organizationId,
        organizationRoutineId,
      });
    },
  );

export const setOrganizationRoutineEnabledAction = actionClientUser
  .metadata({ name: "setOrganizationRoutineEnabled" })
  .inputSchema(setOrganizationRoutineEnabledBody)
  .action(
    async ({
      ctx: { userId },
      parsedInput: { organizationId, organizationRoutineId, enabled },
    }) => {
      await getAuthorizedOrganizationAdminMembership({
        organizationId,
        userId,
        unauthorizedMessage: UNAUTHORIZED_MESSAGE,
      });

      await setOrganizationRoutineEnabled({
        organizationId,
        organizationRoutineId,
        enabled,
      });
    },
  );

export const setMemberOrganizationRoutineEnabledAction = actionClient
  .metadata({ name: "setMemberOrganizationRoutineEnabled" })
  .inputSchema(setMemberOrganizationRoutineEnabledBody)
  .action(
    async ({
      ctx: { emailAccountId, userId },
      parsedInput: { routineId, enabled },
    }) => {
      await setMemberOrganizationRoutineEnabled({
        emailAccountId,
        userId,
        routineId,
        enabled,
      });
    },
  );
