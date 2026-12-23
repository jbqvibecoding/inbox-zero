"use client";

import type { GetIntegrationsResponse } from "@/app/api/mcp/integrations/route";
import { Button } from "@/components/ui/button";
import { useConnectIntegration } from "@/hooks/useConnectIntegration";

/** Connects an app so it can make changes, or asks for that permission. */
export function ConnectIntegrationButton({
  integration,
  openInNewTab,
}: {
  integration: GetIntegrationsResponse["integrations"][number];
  openInNewTab?: boolean; // Keeps unsaved changes on this page
}) {
  const { connect, isConnecting } = useConnectIntegration();

  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      loading={isConnecting}
      onClick={() => connect(integration, { allowChanges: true, openInNewTab })}
    >
      {integration.isReadOnly
        ? "Allow changes"
        : `Connect ${integration.displayName}`}
    </Button>
  );
}
