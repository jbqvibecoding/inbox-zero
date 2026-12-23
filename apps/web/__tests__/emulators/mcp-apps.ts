import http from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";

/**
 * Local stand-ins for the hosted MCP servers of the apps users connect, each on
 * `/<integration name>/mcp`. Streamable HTTP; auth is ignored. Point the app at
 * them with MCP_SERVER_URL_OVERRIDES={"<integration name>":"<url>"}.
 */

export type EmulatedMcpApp = {
  tools: Tool[];
  // The JSON the tool answers with, or undefined for a tool it doesn't have
  callTool: (name: string, args: Record<string, unknown>) => unknown;
};

export type McpAppsEmulator = {
  urls: Record<string, string>;
  close: () => Promise<void>;
};

export async function startMcpAppsEmulator({
  port = 0,
  apps,
}: {
  port?: number;
  apps: Record<string, EmulatedMcpApp>;
}): Promise<McpAppsEmulator> {
  const httpServer = http.createServer((req, res) => {
    handleRequest(req, res, apps).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  // Reject on listen errors (e.g. port collision) instead of hanging
  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, resolve);
  });

  const address = httpServer.address();
  const boundPort =
    address && typeof address === "object" ? address.port : port;

  return {
    urls: Object.fromEntries(
      Object.keys(apps).map((name) => [
        name,
        `http://localhost:${boundPort}/${name}/mcp`,
      ]),
    ),
    close: () =>
      new Promise<void>((resolve, reject) =>
        httpServer.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

async function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  apps: Record<string, EmulatedMcpApp>,
) {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("ok");
    return;
  }

  const name = req.url?.match(/^\/([^/]+)\/mcp$/)?.[1];
  const app = name ? apps[name] : undefined;
  if (!name || !app) {
    res.writeHead(404);
    res.end();
    return;
  }

  if (req.method !== "POST") {
    // Stateless server: no SSE stream (GET) or session teardown (DELETE)
    res.writeHead(405, { Allow: "POST" });
    res.end();
    return;
  }

  const body = await readJsonBody(req);
  const server = createServer(name, app);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  res.on("close", () => {
    transport.close();
    server.close();
  });

  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}

function createServer(name: string, app: EmulatedMcpApp) {
  const server = new Server(
    { name: `${name}-mcp-emulator`, version: "1.0.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: app.tools,
  }));

  server.setRequestHandler(CallToolRequestSchema, (request) => {
    const output = app.callTool(
      request.params.name,
      request.params.arguments ?? {},
    );
    if (output === undefined) {
      const text = `Unknown tool: ${request.params.name}`;
      return { content: [{ type: "text", text }], isError: true };
    }
    return { content: [{ type: "text", text: JSON.stringify(output) }] };
  });

  return server;
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return;
  try {
    return JSON.parse(raw);
  } catch {
    return;
  }
}
