import { NextResponse } from "next/server";
import { withEmailAccount } from "@/utils/middleware";
import prisma from "@/utils/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { ActionApprovalStatus } from "@/generated/prisma/enums";
import { getApprovalExpiryCutoff } from "@/utils/action-approval";

const LIMIT = 50;

export type GetApprovalsResponse = Awaited<ReturnType<typeof getApprovals>>;

export const GET = withEmailAccount("user/approvals", async (request) => {
  const result = await getApprovals({
    emailAccountId: request.auth.emailAccountId,
  });
  return NextResponse.json(result);
});

async function getApprovals({ emailAccountId }: { emailAccountId: string }) {
  // Older items can no longer be approved, so they don't count as waiting.
  const where = {
    approvalStatus: ActionApprovalStatus.PENDING,
    createdAt: { gte: getApprovalExpiryCutoff() },
    executedRule: { emailAccountId },
  } satisfies Prisma.ExecutedActionWhereInput;

  const [approvals, total] = await Promise.all([
    prisma.executedAction.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: LIMIT,
      select: {
        id: true,
        type: true,
        createdAt: true,
        to: true,
        cc: true,
        bcc: true,
        subject: true,
        content: true,
        url: true,
        integrationName: true,
        integrationToolName: true,
        executedRule: {
          select: {
            messageId: true,
            threadId: true,
            rule: { select: { id: true, name: true } },
          },
        },
      },
    }),
    prisma.executedAction.count({ where }),
  ]);

  return { approvals, total };
}
