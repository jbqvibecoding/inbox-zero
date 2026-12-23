import { NextResponse } from "next/server";
import { withEmailAccount } from "@/utils/middleware";
import prisma from "@/utils/prisma";
import { getPendingApprovalWhere } from "@/utils/action-approval.server";

const LIMIT = 50;

export type GetApprovalsResponse = Awaited<ReturnType<typeof getApprovals>>;

export const GET = withEmailAccount("user/approvals", async (request) => {
  const result = await getApprovals({
    emailAccountId: request.auth.emailAccountId,
  });
  return NextResponse.json(result);
});

async function getApprovals({ emailAccountId }: { emailAccountId: string }) {
  const where = getPendingApprovalWhere(emailAccountId);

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
        integrationArgs: true,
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
