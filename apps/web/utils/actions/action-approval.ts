"use server";

import { after } from "next/server";
import { actionClient } from "@/utils/actions/safe-action";
import {
  decideActionApprovalBody,
  stopAskingForApprovalBody,
} from "@/utils/actions/action-approval.validation";
import {
  approvePendingAction,
  rejectPendingAction,
} from "@/utils/action-approval.server";
import { updateApprovalRequestCards } from "@/utils/messaging/approval-requests";
import { stopRequiringApproval } from "@/utils/rule/rule";

export const approveActionAction = actionClient
  .metadata({ name: "approveAction" })
  .inputSchema(decideActionApprovalBody)
  .action(
    async ({
      ctx: { emailAccountId, emailAccount, userId, provider, logger },
      parsedInput: { executedActionId },
    }) => {
      const outcome = await approvePendingAction({
        executedActionId,
        emailAccount: { id: emailAccountId, email: emailAccount.email, userId },
        provider,
        logger,
      });

      after(() =>
        updateApprovalRequestCards({
          executedActionIds: [executedActionId],
          decision: outcome,
          logger,
        }),
      );

      return { outcome };
    },
  );

export const rejectActionAction = actionClient
  .metadata({ name: "rejectAction" })
  .inputSchema(decideActionApprovalBody)
  .action(
    async ({
      ctx: { emailAccountId, logger },
      parsedInput: { executedActionId },
    }) => {
      await rejectPendingAction({ executedActionId, emailAccountId });

      after(() =>
        updateApprovalRequestCards({
          executedActionIds: [executedActionId],
          decision: "REJECTED",
          logger,
        }),
      );
    },
  );

export const stopAskingForApprovalAction = actionClient
  .metadata({ name: "stopAskingForApproval" })
  .inputSchema(stopAskingForApprovalBody)
  .action(
    async ({
      ctx: { emailAccountId },
      parsedInput: { ruleId, actionType, integrationName },
    }) => {
      await stopRequiringApproval({
        ruleId,
        emailAccountId,
        actionType,
        integrationName: integrationName ?? null,
      });
    },
  );
