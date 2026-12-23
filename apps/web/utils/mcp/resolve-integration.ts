import type { McpAuthType } from "@/generated/prisma/enums";
import prisma from "@/utils/prisma";
import { findIntegration } from "@/utils/mcp/integrations";
import type { IntegrationProviderId } from "@/utils/mcp/providers/types";

export const CUSTOM_INTEGRATION_PREFIX = "custom_";

export type ResolvedMcpIntegration = {
  name: string;
  displayName: string;
  serverUrl?: string;
  provider?: { id: IntegrationProviderId; app: string };
  authType: "oauth" | "api-token" | "none";
  scopes: string[];
  skipResourceParam?: boolean;
  filterWriteTools?: boolean;
  allowedTools?: string[];
  chatReadTools?: string[];
  writeTools?: string[];
  writeAccess?: { serverUrl: string; scopes: string[] };
  oauthConfig?: {
    authorization_endpoint: string;
    token_endpoint: string;
    registration_endpoint?: string;
  };
  isCustom: boolean;
  canWrite: boolean; // False while the user hasn't granted the app's `writeAccess`
  oauthClientName: string; // McpIntegration row that holds the OAuth client
};

export async function resolveMcpIntegration({
  name,
  emailAccountId,
  canWrite,
}: {
  name: string;
  emailAccountId: string;
  canWrite?: boolean; // Defaults to what the account's connection was granted
}): Promise<ResolvedMcpIntegration | undefined> {
  if (!name.startsWith(CUSTOM_INTEGRATION_PREFIX)) {
    const builtIn = findIntegration(name);
    if (!builtIn) return;

    const integration = {
      ...builtIn,
      isCustom: false,
      canWrite: true,
      oauthClientName: name,
    };
    if (!builtIn.writeAccess) return integration;

    if (!(canWrite ?? (await hasWriteAccess({ name, emailAccountId })))) {
      return { ...integration, canWrite: false, writeTools: [] };
    }

    // An OAuth client can only ask for the scopes it registered, so changes
    // get their own. Read-only connections keep refreshing with the old one.
    return {
      ...integration,
      ...builtIn.writeAccess,
      oauthClientName: `${name}:write`,
    };
  }

  // A custom server is only resolvable by the email account that registered it
  const custom = await prisma.mcpIntegration.findFirst({
    where: { name, emailAccountId },
    select: {
      name: true,
      displayName: true,
      serverUrl: true,
      authType: true,
    },
  });

  if (!custom?.serverUrl || !custom.authType) return;

  return {
    name: custom.name,
    displayName: custom.displayName || custom.name,
    serverUrl: custom.serverUrl,
    authType: fromDbAuthType(custom.authType),
    scopes: [],
    isCustom: true,
    canWrite: true,
    oauthClientName: custom.name,
  };
}

export function fromDbAuthType(
  authType: McpAuthType,
): ResolvedMcpIntegration["authType"] {
  return AUTH_TYPE_FROM_DB[authType];
}

export function toDbAuthType(
  authType: ResolvedMcpIntegration["authType"],
): McpAuthType {
  return AUTH_TYPE_TO_DB[authType];
}

async function hasWriteAccess({
  name,
  emailAccountId,
}: {
  name: string;
  emailAccountId: string;
}) {
  const connection = await prisma.mcpConnection.findFirst({
    where: { emailAccountId, integration: { name } },
    select: { canWrite: true },
  });
  return !!connection?.canWrite;
}

const AUTH_TYPE_FROM_DB: Record<
  McpAuthType,
  ResolvedMcpIntegration["authType"]
> = {
  OAUTH: "oauth",
  API_TOKEN: "api-token",
  NONE: "none",
};

const AUTH_TYPE_TO_DB: Record<ResolvedMcpIntegration["authType"], McpAuthType> =
  {
    oauth: "OAUTH",
    "api-token": "API_TOKEN",
    none: "NONE",
  };
