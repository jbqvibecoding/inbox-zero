import { Client } from "pg";

export const ORGANIZATION_ID = "playwright-organization";
const TEAMMATE_ID = "playwright-organization-teammate";
const TEAMMATE_TIMEZONE = "Asia/Tokyo";

// The signed-in account owns the organization. The other member lives in Tokyo.
export async function seedOrganization(emailAccountId: string) {
  await withClient(async (client) => {
    await deleteSeededState(client);
    await client.query(
      `INSERT INTO "User" (id, email, "createdAt", "updatedAt")
       VALUES ($1, $2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [TEAMMATE_ID, `${TEAMMATE_ID}@example.com`],
    );
    await client.query(
      `INSERT INTO "Account"
         (id, "userId", provider, "providerAccountId", type, "createdAt",
          "updatedAt")
       VALUES ($1, $1, 'google', $1, 'oauth', CURRENT_TIMESTAMP,
               CURRENT_TIMESTAMP)`,
      [TEAMMATE_ID],
    );
    await client.query(
      `INSERT INTO "EmailAccount"
         (id, email, "userId", "accountId", timezone, "createdAt", "updatedAt")
       VALUES ($1, $2, $1, $1, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [TEAMMATE_ID, `${TEAMMATE_ID}@example.com`, TEAMMATE_TIMEZONE],
    );
    await client.query(
      `INSERT INTO "Organization" (id, name, slug, "createdAt", "updatedAt")
       VALUES ($1, 'Harbor Studio', $1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [ORGANIZATION_ID],
    );
    await client.query(
      `INSERT INTO "Member"
         (id, "organizationId", "emailAccountId", role, "createdAt",
          "updatedAt")
       VALUES ('playwright-organization-owner', $1, $2, 'owner',
               CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
              ('playwright-organization-member', $1, $3, 'member',
               CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [ORGANIZATION_ID, emailAccountId, TEAMMATE_ID],
    );
  });
}

export async function cleanupOrganization() {
  await withClient(deleteSeededState);
}

// Each member's copy of a routine, with its next run on their own clock.
export async function getMemberRoutines(emailAccountId: string) {
  return withClient(async (client) => {
    const result = await client.query<{
      member: string;
      enabled: boolean;
      nextRun: string;
      timezone: string | null;
    }>(
      `SELECT CASE WHEN ea.id = $2 THEN 'me' ELSE 'teammate' END AS member,
              aj.enabled,
              to_char(
                aj."nextRunAt" AT TIME ZONE 'UTC'
                  AT TIME ZONE COALESCE(ea.timezone, 'UTC'),
                'HH24:MI'
              ) AS "nextRun",
              ea.timezone
       FROM "AutomationJob" aj
       JOIN "OrganizationRoutine" r ON r.id = aj."organizationRoutineId"
       JOIN "EmailAccount" ea ON ea.id = aj."emailAccountId"
       WHERE r."organizationId" = $1
       ORDER BY member`,
      [ORGANIZATION_ID, emailAccountId],
    );
    return result.rows;
  });
}

async function deleteSeededState(client: Client) {
  await client.query(`DELETE FROM "Organization" WHERE id = $1`, [
    ORGANIZATION_ID,
  ]);
  await client.query(`DELETE FROM "User" WHERE id = $1`, [TEAMMATE_ID]);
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
