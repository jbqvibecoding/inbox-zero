import { Client } from "pg";

// Apps served by scripts/mcp-apps-emulator.ts
const APPS = {
  todoist: [{ name: "add-tasks", isWrite: true }],
  linear: [
    { name: "list_teams", isWrite: false },
    { name: "list_issues", isWrite: false },
    { name: "save_issue", isWrite: true },
  ],
};

type AppName = keyof typeof APPS;

export async function connectMcpApp(
  emailAccountId: string,
  app: AppName,
  { canWrite = false }: { canWrite?: boolean } = {},
) {
  await disconnectMcpApp(emailAccountId, app);
  await withClient(async (client) => {
    const integration = await client.query<{ id: string }>(
      `INSERT INTO "McpIntegration" (id, name, "createdAt", "updatedAt")
       VALUES ($1, $2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT (name) DO UPDATE SET "updatedAt" = CURRENT_TIMESTAMP
       RETURNING id`,
      [getIntegrationId(app), app],
    );
    const connectionId = getConnectionId(emailAccountId, app);
    await client.query(
      `INSERT INTO "McpConnection" (
         id, name, "isActive", "canWrite", "accessToken", "integrationId",
         "emailAccountId", "createdAt", "updatedAt"
       )
       VALUES ($1, $2, true, $3, 'emulator-token', $4, $5,
               CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [
        connectionId,
        `Playwright ${app}`,
        canWrite,
        integration.rows[0]?.id,
        emailAccountId,
      ],
    );
    for (const tool of APPS[app]) {
      await client.query(
        `INSERT INTO "McpTool" (
           id, name, "isEnabled", "isWrite", "connectionId",
           "createdAt", "updatedAt"
         )
         VALUES ($1, $2, true, $3, $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [`${connectionId}-${tool.name}`, tool.name, tool.isWrite, connectionId],
      );
    }
  });
}

/** What the app's consent screen would do. */
export async function allowMcpAppChanges(emailAccountId: string, app: AppName) {
  await withClient((client) =>
    client.query(`UPDATE "McpConnection" SET "canWrite" = true WHERE id = $1`, [
      getConnectionId(emailAccountId, app),
    ]),
  );
}

export async function disconnectMcpApp(emailAccountId: string, app: AppName) {
  await withClient(async (client) => {
    await client.query(`DELETE FROM "McpConnection" WHERE id = $1`, [
      getConnectionId(emailAccountId, app),
    ]);
    await client.query(
      `DELETE FROM "McpIntegration"
       WHERE id = $1
         AND NOT EXISTS (
           SELECT 1 FROM "McpConnection" WHERE "integrationId" = $1
         )`,
      [getIntegrationId(app)],
    );
  });
}

function getIntegrationId(app: AppName) {
  return `playwright-mcp-${app}`;
}

function getConnectionId(emailAccountId: string, app: AppName) {
  return `${emailAccountId}-playwright-${app}`;
}

async function withClient<T>(callback: (client: Client) => Promise<T>) {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return await callback(client);
  } finally {
    await client.end();
  }
}
