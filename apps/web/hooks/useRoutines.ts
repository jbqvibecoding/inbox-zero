import useSWR from "swr";
import type { GetRoutinesResponse } from "@/app/api/user/routines/route";
import { AutomationJobRunStatus } from "@/generated/prisma/enums";
import { useAccount } from "@/providers/EmailAccountProvider";
import { ONE_HOUR_MS } from "@/utils/date";
import { getAccountScopedKey } from "@/utils/swr";

const IN_PROGRESS_REFRESH_MS = 5000;

export function useRoutines() {
  const { emailAccountId } = useAccount();
  return useSWR<GetRoutinesResponse>(
    getAccountScopedKey("/api/user/routines", emailAccountId),
    {
      // Keeps "Send now" progress current until the run finishes.
      refreshInterval: (data) =>
        data?.routines.some((routine) => isRoutineRunInProgress(routine))
          ? IN_PROGRESS_REFRESH_MS
          : 0,
    },
  );
}

// A run that hasn't finished within an hour is skipped as stale, so it no
// longer counts as in progress.
export function isRoutineRunInProgress(
  routine: GetRoutinesResponse["routines"][number],
) {
  const { lastRun } = routine;
  if (!lastRun) return false;

  return (
    (lastRun.status === AutomationJobRunStatus.PENDING ||
      lastRun.status === AutomationJobRunStatus.RUNNING) &&
    Date.now() - new Date(lastRun.at).getTime() < ONE_HOUR_MS
  );
}
