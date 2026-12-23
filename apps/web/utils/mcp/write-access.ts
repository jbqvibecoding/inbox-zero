import { SafeError } from "@/utils/error";
import { isIntegrationActionEnabledForUserId } from "@/utils/integration-action.server";
import type { Logger } from "@/utils/logger";
import { findIntegration } from "@/utils/mcp/integrations";
import { assertIntegrationsTierAccess } from "@/utils/mcp/tier-access";
import prisma from "@/utils/prisma";

/** Every check a change needs that the user makes in an app outside rules. */
export async function assertCanChangeIntegration({
  integrationName,
  emailAccountId,
  userId,
  logger,
}: {
  integrationName: string;
  emailAccountId: string;
  userId: string;
  logger: Logger;
}) {
  if (!(await isIntegrationActionEnabledForUserId(userId))) {
    throw new SafeError("Integration actions are not enabled for this user.");
  }
  await assertIntegrationsTierAccess({ userId, logger });
  await assertIntegrationsCanWrite({
    integrationNames: [integrationName],
    emailAccountId,
  });
}

/** Throws a message for the user if one of the apps can't make changes. */
export async function assertIntegrationsCanWrite({
  integrationNames,
  emailAccountId,
}: {
  integrationNames: string[];
  emailAccountId: string;
}) {
  const connections = await prisma.mcpConnection.findMany({
    where: {
      emailAccountId,
      isActive: true,
      integration: { name: { in: integrationNames } },
    },
    select: { canWrite: true, integration: { select: { name: true } } },
  });

  for (const name of integrationNames) {
    const app = findIntegration(name);
    const displayName = app?.displayName ?? "This app";
    const connection = connections.find(
      (candidate) => candidate.integration.name === name,
    );

    if (!connection) {
      throw new SafeError(
        `${displayName} isn't connected. Connect it to use this action.`,
      );
    }
    if (app?.writeAccess && !connection.canWrite) {
      throw new SafeError(
        `${displayName} doesn't allow changes yet. Allow them on the Integrations page.`,
      );
    }
  }
}
