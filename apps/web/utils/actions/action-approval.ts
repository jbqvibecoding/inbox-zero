"use server";

import { actionClient } from "@/utils/actions/safe-action";
import { decideActionApprovalBody } from "@/utils/actions/action-approval.validation";
import {
  approvePendingAction,
  rejectPendingAction,
} from "@/utils/action-approval.server";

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
      return { outcome };
    },
  );

export const rejectActionAction = actionClient
  .metadata({ name: "rejectAction" })
  .inputSchema(decideActionApprovalBody)
  .action(
    async ({ ctx: { emailAccountId }, parsedInput: { executedActionId } }) => {
      await rejectPendingAction({ executedActionId, emailAccountId });
    },
  );
