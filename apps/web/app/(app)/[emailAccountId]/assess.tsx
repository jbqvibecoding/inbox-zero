"use client";

import { isValidTimeZone } from "@inboxzero/scheduling";
import { useAction } from "next-safe-action/hooks";
import { useEffect } from "react";
import type { EmailAccountFullResponse } from "@/app/api/user/email-account/route";
import {
  analyzeWritingStyleAction,
  assessAction,
} from "@/utils/actions/assess";
import { fillMissingTimezoneAction } from "@/utils/actions/calendar";
import { useAccount } from "@/providers/EmailAccountProvider";
import { useOrgAccess } from "@/hooks/useOrgAccess";
import { useOrgSWR } from "@/hooks/useOrgSWR";
import { useProductAnalytics } from "@/hooks/useProductAnalytics";

export function AssessUser() {
  const { emailAccountId } = useAccount();
  const { isAccountOwner } = useOrgAccess();
  const analytics = useProductAnalytics();
  // Shares the request useOrgAccess makes.
  const { data: emailAccount } = useOrgSWR<EmailAccountFullResponse>(
    "/api/user/email-account",
  );
  const isTimezoneMissing =
    emailAccount?.id === emailAccountId && emailAccount.timezone === null;
  const { execute: executeAssess } = useAction(
    assessAction.bind(null, emailAccountId),
  );
  const { execute: executeAnalyzeWritingStyle } = useAction(
    analyzeWritingStyleAction.bind(null, emailAccountId),
  );
  const { execute: executeFillTimezone } = useAction(
    fillMissingTimezoneAction.bind(null, emailAccountId),
    {
      onSuccess: ({ data, input }) => {
        if (!data?.updated) return;
        analytics.captureAction("timezone_auto_set", {
          detected_timezone: input.timezone,
        });
      },
    },
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: only run once
  useEffect(() => {
    // Skip assessment when an admin is viewing someone else's account
    if (!emailAccountId || !isAccountOwner) return;

    executeAssess();
    executeAnalyzeWritingStyle();
  }, [emailAccountId, isAccountOwner]);

  // Routines from the user's organization run on their clock, even if they
  // never open a page that asks for a timezone.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only run once
  useEffect(() => {
    if (!isAccountOwner || !isTimezoneMissing) return;

    const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    if (isValidTimeZone(timeZone)) executeFillTimezone({ timezone: timeZone });
  }, [emailAccountId, isAccountOwner, isTimezoneMissing]);

  return null;
}
