import { useState } from "react";
import type { GetIntegrationsResponse } from "@/app/api/mcp/integrations/route";
import { startMcpOAuth } from "@/app/(app)/[emailAccountId]/integrations/startMcpOAuth";
import { toastError } from "@/components/Toast";
import { useProductAnalytics } from "@/hooks/useProductAnalytics";
import { useAccount } from "@/providers/EmailAccountProvider";

type Integration = Pick<
  GetIntegrationsResponse["integrations"][number],
  "name" | "displayName" | "authType"
>;

/** Sends the user to the app's consent screen, then back to Integrations. */
export function useConnectIntegration() {
  const { emailAccountId } = useAccount();
  const analytics = useProductAnalytics("integrations");
  const [isConnecting, setIsConnecting] = useState(false);

  async function connect(
    integration: Integration,
    {
      allowChanges = false,
      openInNewTab = false,
    }: { allowChanges?: boolean; openInNewTab?: boolean } = {},
  ) {
    analytics.captureAction("integration_connect_started", {
      integration: integration.name,
      auth_type: integration.authType,
      allow_changes: allowChanges,
    });
    setIsConnecting(true);

    try {
      await startMcpOAuth({
        integrationName: integration.name,
        emailAccountId,
        allowChanges,
        openInNewTab,
      });
      // This page only stays when the consent screen has its own tab
      if (openInNewTab) setIsConnecting(false);
    } catch (error) {
      analytics.captureAction("integration_connect_failed", {
        integration: integration.name,
        reason: "auth_url_error",
        error_message:
          error instanceof Error && error.message ? error.message : undefined,
      });
      console.error(
        `Failed to initiate ${integration.name} connection:`,
        error,
      );
      toastError({
        title: `Error connecting to ${integration.displayName}`,
        description:
          error instanceof Error && error.message
            ? error.message
            : "Please try again or contact support if the issue persists.",
      });
      setIsConnecting(false);
    }
  }

  return { connect, isConnecting };
}
