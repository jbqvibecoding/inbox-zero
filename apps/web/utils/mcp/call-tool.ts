import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import {
  type ResolvedMcpIntegration,
  resolveMcpIntegration,
} from "@/utils/mcp/resolve-integration";
import {
  getIntegrationRemoteSelectTools,
  getIntegrationToolSpec,
} from "@/utils/mcp/tool-specs";
import { getResultMessage } from "@/utils/mcp/tool-result";
import { createMcpTransport } from "@/utils/mcp/transport";
import { getMcpServerConnection } from "@/utils/mcp/server-connection";
import prisma from "@/utils/prisma";
import { createScopedLogger } from "@/utils/logger";

const logger = createScopedLogger("mcp-call-tool");

/** The app may have made the change, for example before it stopped answering. */
export class McpToolOutcomeUnknownError extends Error {}

/** The app answered that it didn't make the change. */
export class McpToolRejectedError extends Error {
  // Private because errors are logged, and this can quote the user's data
  readonly #reason: string | undefined;

  constructor(message: string, reason: string | undefined) {
    super(message);
    this.#reason = reason;
  }

  /** The app's own explanation, if it gave one. */
  get reason() {
    return this.#reason;
  }
}

export async function callMcpTool({
  emailAccountId,
  integration: integrationName,
  toolName,
  args,
}: {
  emailAccountId: string;
  integration: string;
  toolName: string;
  args: Record<string, unknown>;
}) {
  const integration = await resolveMcpIntegration({
    name: integrationName,
    emailAccountId,
  });
  if (!integration) throw new Error(`Unknown integration: ${integrationName}`);

  if (!(await isCallableTool({ integration, toolName, emailAccountId }))) {
    throw new Error(`Tool ${toolName} is not callable for ${integrationName}`);
  }

  const transport = createMcpTransport(
    await getMcpServerConnection(integration, emailAccountId),
  );

  const client = new Client({
    name: `inbox-zero-${integrationName}`,
    version: "1.0.0",
  });
  let isOutcomeUnknown = false;
  let isRejected = false;
  let rejectionReason: string | undefined;

  try {
    await client.connect(transport);
    const result = await client
      .callTool({ name: toolName, arguments: args })
      .catch((error) => {
        isRejected = isRejection(error);
        isOutcomeUnknown = !isRejected;
        if (error instanceof McpError) rejectionReason = error.message;
        throw error;
      });

    const spec = getIntegrationToolSpec(integrationName, toolName);
    if (
      result.isError ||
      spec?.parseResult(result.content).isCreated === false
    ) {
      isRejected = true;
      rejectionReason = getResultMessage(result.content);
      throw new Error("MCP tool returned an error");
    }

    logger.info("Called MCP tool", { integration: integrationName, toolName });

    return result.content;
  } catch (error) {
    logger.error("Failed to call MCP tool", {
      integration: integrationName,
      toolName,
      errorType: error instanceof Error ? error.name : typeof error,
      isOutcomeUnknown,
    });
    logger.trace("MCP tool call failure details", () => ({ error }));

    const message = `Failed to call ${integrationName} tool ${toolName}`;
    if (isOutcomeUnknown) throw new McpToolOutcomeUnknownError(message);
    if (isRejected) throw new McpToolRejectedError(message, rejectionReason);
    throw new Error(message);
  } finally {
    await client.close();
    await transport.close();
  }
}

async function isCallableTool({
  integration,
  toolName,
  emailAccountId,
}: {
  integration: ResolvedMcpIntegration;
  toolName: string;
  emailAccountId: string;
}) {
  // Users choose which tools of their own servers may be used
  if (integration.isCustom) {
    const tool = await prisma.mcpTool.findFirst({
      where: {
        name: toolName,
        isEnabled: true,
        connection: {
          emailAccountId,
          isActive: true,
          integration: { name: integration.name },
        },
      },
      select: { id: true },
    });
    return !!tool;
  }

  // Write tools come from the registry; the read tools the app calls itself are
  // derived from the specs that declare them, so the two cannot drift apart.
  return [
    ...(integration.writeTools ?? []),
    ...getIntegrationRemoteSelectTools(integration.name),
  ].includes(toolName);
}

const REJECTION_CODES: number[] = [
  ErrorCode.ParseError,
  ErrorCode.InvalidRequest,
  ErrorCode.MethodNotFound,
  ErrorCode.InvalidParams,
];

// Errors that prove the server didn't run the tool. A timeout, a dropped
// connection or a server error can come after it did.
function isRejection(error: unknown) {
  if (error instanceof McpError) return REJECTION_CODES.includes(error.code);
  if (error instanceof StreamableHTTPError) {
    return !!error.code && error.code >= 400 && error.code < 500;
  }
  return false;
}
