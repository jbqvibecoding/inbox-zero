import { createMCPClient } from "@ai-sdk/mcp";
import {
  CUSTOM_INTEGRATION_PREFIX,
  type ResolvedMcpIntegration,
  resolveMcpIntegration,
} from "@/utils/mcp/resolve-integration";
import prisma from "@/utils/prisma";
import { createScopedLogger, type Logger } from "@/utils/logger";
import { createMcpTransport } from "@/utils/mcp/transport";
import { getMcpServerConnection } from "@/utils/mcp/server-connection";
import { isValidMcpToolName } from "@/utils/mcp/tool-name";

type MCPClient = Awaited<ReturnType<typeof createMCPClient>>;
type MCPTool = Awaited<ReturnType<MCPClient["tools"]>>[string];

export type MCPToolsResult = {
  tools: Record<string, unknown>;
  unavailableApps: string[]; // Connected, but they couldn't be reached
  cleanup: () => Promise<void>;
};

/** A change an agent wants to make in one of the user's apps. */
export type PreparedMcpWrite = {
  integration: string;
  app: string; // The integration's name for the user
  tool: string;
  args: Record<string, unknown>;
};

type PrepareWrite = (write: PreparedMcpWrite) => string;

const CONNECT_TIMEOUT_MS = 20_000;

export async function createMcpToolsForAgent(
  emailAccountId: string,
  {
    reservedToolNames = [],
    prepareWrite,
    abortSignal,
  }: {
    reservedToolNames?: string[];
    // For an agent whose changes the user confirms. It also gets the tools that
    // make changes, but calling one only calls this. The text goes to the model.
    prepareWrite?: PrepareWrite;
    abortSignal?: AbortSignal;
  } = {},
): Promise<MCPToolsResult> {
  const logger = createScopedLogger("ai-mcp-tools").with({ emailAccountId });

  try {
    const enabledReadTools = { isEnabled: true, isWrite: false };
    const connections = await prisma.mcpConnection.findMany({
      where: {
        emailAccountId,
        isActive: true,
        // An app can have tools to make changes but none to read
        ...(prepareWrite ? {} : { tools: { some: enabledReadTools } }),
      },
      select: {
        id: true,
        canWrite: true,
        integration: {
          select: {
            id: true,
            name: true,
          },
        },
        tools: {
          where: enabledReadTools,
          select: {
            name: true,
          },
        },
      },
    });

    if (connections.length === 0) {
      return {
        tools: {},
        unavailableApps: [],
        cleanup: async () => {},
      };
    }

    const clients: MCPClient[] = [];
    const unavailableApps: string[] = [];

    const loadedApps = await Promise.all(
      connections.map(async (connection) => {
        const { integration } = connection;
        const integrationConfig = await resolveMcpIntegration({
          name: integration.name,
          emailAccountId,
          canWrite: connection.canWrite,
        });

        if (!integrationConfig) {
          logger.warn("Integration config not found", {
            integration: integration.name,
          });
          return;
        }

        const readToolNames = connection.tools.map((tool) => tool.name);
        const writeToolNames: string[] = [];
        if (prepareWrite) {
          readToolNames.push(...(integrationConfig.chatReadTools ?? []));
          writeToolNames.push(...(integrationConfig.writeTools ?? []));
        }
        if (!readToolNames.length && !writeToolNames.length) return;

        try {
          const transport = createMcpTransport(
            await getMcpServerConnection(integrationConfig, emailAccountId),
          );

          const signal = AbortSignal.any([
            AbortSignal.timeout(CONNECT_TIMEOUT_MS),
            ...(abortSignal ? [abortSignal] : []),
          ]);
          const mcpClient = await createMCPClient({
            transport,
            initializationOptions: { signal },
          });
          clients.push(mcpClient);

          const mcpTools = await Promise.race([
            mcpClient.tools(),
            rejectOnAbort(signal),
          ]);

          return {
            integrationId: integration.id,
            // Custom names carry a 32-char id; a short slice keeps prefixed tool
            // names within provider length limits
            toolPrefix: integrationConfig.isCustom
              ? integration.name.slice(0, CUSTOM_INTEGRATION_PREFIX.length + 8)
              : integration.name,
            tools: selectTools({
              mcpTools,
              readToolNames,
              writeToolNames,
              integration: integrationConfig,
              prepareWrite,
            }),
          };
        } catch (error) {
          logger.error("Failed to create MCP client for integration", {
            error,
            integration: integration.name,
          });
          // Continue with other integrations
          unavailableApps.push(integrationConfig.displayName);
        }
      }),
    );

    const toolsByIntegration = new Map(
      loadedApps.flatMap((app) => (app ? [[app.integrationId, app]] : [])),
    );
    const allTools = mergeToolsWithConflictResolution(
      toolsByIntegration,
      reservedToolNames,
      logger,
    );

    return {
      tools: allTools,
      unavailableApps,
      cleanup: async () => {
        await Promise.all(
          clients.map(async (client) => {
            try {
              await client.close();
            } catch (error) {
              logger.warn("Error closing MCP client", { error });
            }
          }),
        );
      },
    };
  } catch (error) {
    logger.error("Failed to create MCP tools for agent", { error });
    return {
      tools: {},
      unavailableApps: [],
      cleanup: async () => {},
    };
  }
}

function selectTools({
  mcpTools,
  readToolNames,
  writeToolNames,
  integration,
  prepareWrite,
}: {
  mcpTools: Record<string, MCPTool>;
  readToolNames: string[];
  writeToolNames: string[];
  integration: ResolvedMcpIntegration;
  prepareWrite: PrepareWrite | undefined;
}): Record<string, unknown> {
  const tools: Record<string, unknown> = {};

  for (const [toolName, mcpTool] of Object.entries(mcpTools)) {
    const isWriteTool = writeToolNames.includes(toolName);
    if (!isWriteTool && !readToolNames.includes(toolName)) continue;

    // Nothing says which tools of a user's own server make changes, so all but
    // the ones it marks as read-only count as if they do
    const canChangeData =
      isWriteTool || (integration.isCustom && !isMarkedReadOnly(mcpTool));

    tools[toolName] =
      prepareWrite && canChangeData
        ? {
            ...mcpTool,
            execute: async (args: Record<string, unknown>) =>
              prepareWrite({
                integration: integration.name,
                app: integration.displayName,
                tool: toolName,
                args,
              }),
          }
        : mcpTool;
  }

  return tools;
}

function isMarkedReadOnly(mcpTool: MCPTool) {
  const annotations = mcpTool.metadata?.annotations as
    | { readOnlyHint?: boolean }
    | undefined;
  return annotations?.readOnlyHint === true;
}

function rejectOnAbort(signal: AbortSignal) {
  return new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
}

/**
 * Merges tools from multiple integrations, adding integration prefix only when there are naming conflicts.
 *
 * @param toolsByIntegration - Map of integration tools grouped by integration
 * @param reservedToolNames - Names owned by non-MCP tools in the same tool set
 * @returns Merged tools with prefixes added only for conflicting names
 */
function mergeToolsWithConflictResolution(
  toolsByIntegration: Map<
    string,
    { toolPrefix: string; tools: Record<string, unknown> }
  >,
  reservedToolNames: string[],
  logger: Logger,
): Record<string, unknown> {
  const allTools: Record<string, unknown> = {};
  const toolNameToIntegrations = new Map<string, string[]>();

  // Build a map of tool names to their integrations
  for (const [_, { toolPrefix, tools }] of toolsByIntegration) {
    for (const toolName of Object.keys(tools)) {
      if (!toolNameToIntegrations.has(toolName)) {
        toolNameToIntegrations.set(toolName, []);
      }
      toolNameToIntegrations.get(toolName)!.push(toolPrefix);
    }
  }

  // Merge tools, prefixing only when there's a conflict
  for (const [__, { toolPrefix, tools }] of toolsByIntegration) {
    for (const [toolName, toolDef] of Object.entries(tools)) {
      const integrationsWithThisTool = toolNameToIntegrations.get(toolName)!;

      const finalToolName =
        integrationsWithThisTool.length > 1 ||
        reservedToolNames.includes(toolName)
          ? `${toolPrefix}-${toolName}`
          : toolName;

      // One invalid name would fail the whole model call, not just this tool
      if (!isValidMcpToolName(finalToolName)) {
        logger.warn("Skipping MCP tool with an unsupported name", {
          toolPrefix,
          nameLength: finalToolName.length,
        });
        continue;
      }

      allTools[finalToolName] = toolDef;
    }
  }

  return allTools;
}
