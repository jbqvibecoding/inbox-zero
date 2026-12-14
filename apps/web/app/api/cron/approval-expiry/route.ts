import { NextResponse } from "next/server";
import { expireStaleApprovals } from "@/utils/action-approval.server";
import { hasCronSecret, hasPostCronSecret } from "@/utils/cron";
import { captureException } from "@/utils/error";
import { updateApprovalRequestCards } from "@/utils/messaging/approval-requests";
import { type RequestWithLogger, withError } from "@/utils/middleware";

export const maxDuration = 300;

// Bounds one run; an hourly schedule clears any backlog over a few runs.
const EXPIRY_BATCH_SIZE = 200;

export const GET = withError("cron/approval-expiry", async (request) => {
  if (!hasCronSecret(request)) {
    captureException(
      new Error("Unauthorized request: api/cron/approval-expiry"),
    );
    return new Response("Unauthorized", { status: 401 });
  }

  return expireApprovals(request);
});

export const POST = withError("cron/approval-expiry", async (request) => {
  if (!(await hasPostCronSecret(request))) {
    captureException(
      new Error("Unauthorized cron request: api/cron/approval-expiry"),
    );
    return new Response("Unauthorized", { status: 401 });
  }

  return expireApprovals(request);
});

async function expireApprovals(request: RequestWithLogger) {
  const expiredIds = await expireStaleApprovals({ limit: EXPIRY_BATCH_SIZE });
  // No decision passed: anything approved or rejected meanwhile keeps showing
  // its own result.
  await updateApprovalRequestCards({
    executedActionIds: expiredIds,
    logger: request.logger,
  });

  request.logger.info("Expired stale approval requests", {
    count: expiredIds.length,
  });
  return NextResponse.json({ expired: expiredIds.length });
}
