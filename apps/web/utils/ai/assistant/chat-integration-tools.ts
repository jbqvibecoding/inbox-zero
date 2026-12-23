import { type InferUITool, tool } from "ai";
import { z } from "zod";
import type { AssistantResponseSurface } from "@/utils/ai/assistant/chat";
import { runIntegrationAgent } from "@/utils/ai/mcp/integration-agent";
import type { EmailAccountWithAI } from "@/utils/llms/types";
import type { Logger } from "@/utils/logger";
import { findIntegration } from "@/utils/mcp/integrations";
import { hasIntegrationsTierAccess } from "@/utils/mcp/tier-access";
import prisma from "@/utils/prisma";

// The webhook that answers a chat app has 120 seconds, and the model can start
// this up to 60 seconds in
const TIME_LIMIT_MS = {
  web: 120_000,
  email: 120_000,
  messaging: 40_000,
} satisfies Record<AssistantResponseSurface, number>;

/** The user's connected apps, described for the model. Empty if none are usable. */
export async function getConnectedAppsForChat({
  emailAccountId,
  userId,
  logger,
}: {
  emailAccountId: string;
  userId: string;
  logger: Logger;
}): Promise<string[]> {
  try {
    const connections = await prisma.mcpConnection.findMany({
      where: { emailAccountId, isActive: true },
      orderBy: { createdAt: "asc" },
      select: {
        canWrite: true,
        integration: { select: { name: true, displayName: true } },
        tools: {
          where: { isEnabled: true, isWrite: false },
          select: { id: true },
          take: 1,
        },
      },
    });

    const apps = connections.flatMap(
      ({ canWrite, integration, tools }) =>
        describeApp({
          name: integration.name,
          customName: integration.displayName,
          canWrite,
          hasReadTools: tools.length > 0,
        }) ?? [],
    );

    if (!apps.length || !(await hasIntegrationsTierAccess(userId))) return [];
    return apps;
  } catch (error) {
    // The chat works without them
    logger.error("Failed to load the connected apps for chat", { error });
    return [];
  }
}

export const askIntegrationsTool = ({
  emailAccount,
  connectedApps,
  responseSurface,
  logger,
}: {
  emailAccount: EmailAccountWithAI & { name?: string | null };
  connectedApps: string[];
  responseSurface: AssistantResponseSurface;
  logger: Logger;
}) =>
  tool({
    description: `Look something up in the user's connected apps, or prepare a change there. Connected: ${connectedApps.join(", ")}. Lookups run right away. A change is only prepared: the user gets a card with the details, and nothing is written until they confirm it. Say it is ready to confirm, never that it is done. Make one call per change.`,
    inputSchema: z.object({
      request: z
        .string()
        .trim()
        .min(1)
        .describe(
          "The full request in plain words, including every name, date and detail it needs. The apps can't see this chat or the user's emails.",
        ),
    }),
    execute: async ({ request }, { abortSignal }) => {
      logger.trace("Tool call: ask_integrations", { request });

      const timeLimit = AbortSignal.timeout(TIME_LIMIT_MS[responseSurface]);

      try {
        const { summary, change, unavailableApps } = await runIntegrationAgent({
          request,
          emailAccount,
          abortSignal: abortSignal
            ? AbortSignal.any([abortSignal, timeLimit])
            : timeLimit,
          logger,
        });

        if (change) {
          return {
            success: true as const,
            actionType: "change_integration" as const,
            requiresConfirmation: true as const,
            confirmationState: "pending" as const,
            summary,
            change,
            ...(unavailableApps.length > 0 && { unavailableApps }),
            nextStep:
              responseSurface === "web"
                ? "Tell the user it is ready to confirm on the card."
                : "Tell the user to confirm it in the Inbox Zero app. Nothing is written until they do.",
          };
        }

        if (summary) {
          return {
            success: true as const,
            summary,
            ...(unavailableApps.length > 0 && { unavailableApps }),
          };
        }

        if (unavailableApps.length > 0) {
          return {
            error: `Couldn't reach ${unavailableApps.join(", ")}. Try again later.`,
          };
        }
      } catch (error) {
        logger.error("Failed to ask the connected apps", { error });
      }

      return {
        error:
          "Couldn't get an answer from the connected apps. Try again, or ask for less at once.",
      };
    },
  });

export type AskIntegrationsTool = InferUITool<
  ReturnType<typeof askIntegrationsTool>
>;

function describeApp({
  name,
  customName,
  canWrite,
  hasReadTools,
}: {
  name: string;
  customName: string | null;
  canWrite: boolean;
  hasReadTools: boolean;
}): string | null {
  const app = findIntegration(name);
  // A server the user added. Its tools have to be asked what they can do.
  if (!app) return hasReadTools ? customName : null;

  const appName = app.shortName ?? app.displayName;
  if (app.writeTools?.length && (canWrite || !app.writeAccess)) return appName;
  if (!hasReadTools && !app.chatReadTools?.length) return null;

  return app.writeAccess
    ? `${appName} (lookups only until the user allows changes on the Integrations page)`
    : `${appName} (lookups only)`;
}
