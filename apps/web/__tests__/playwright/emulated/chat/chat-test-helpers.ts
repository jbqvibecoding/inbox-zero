import type { Page } from "@playwright/test";
import { Client } from "pg";
import type { RoutineRunData } from "@/utils/automation-jobs/thread";

export const SEEDED_CHAT_ID = "playwright-manage-chat";

export async function seedChat(emailAccountId: string) {
  await withClient(async (client) => {
    await deleteSeededChat(client);
    await client.query(
      `INSERT INTO "Chat" (id, "emailAccountId", name, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [SEEDED_CHAT_ID, emailAccountId, "Inbox planning"],
    );
    await client.query(
      `INSERT INTO "ChatMessage" (id, "chatId", role, parts, "createdAt", "updatedAt")
       VALUES ($1, $2, 'user', $3::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
              ($4, $2, 'assistant', $5::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [
        `${SEEDED_CHAT_ID}-user`,
        SEEDED_CHAT_ID,
        JSON.stringify([
          { type: "text", text: "Help me make a plan for today's inbox." },
        ]),
        `${SEEDED_CHAT_ID}-assistant`,
        JSON.stringify([
          {
            type: "text",
            text: "Start with unread mail, then review anything awaiting a reply.",
          },
        ]),
      ],
    );
  });
}

/** Adds a chat of alternating "Message 1", "Message 2"… and returns its id. */
export async function seedLongChat(
  emailAccountId: string,
  { messageCount }: { messageCount: number },
) {
  await withClient(async (client) => {
    await client.query(
      `INSERT INTO "Chat" (id, "emailAccountId", name, "createdAt", "updatedAt")
       VALUES ($1, $2, 'Long chat', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [SEEDED_CHAT_ID, emailAccountId],
    );
    await client.query(
      `INSERT INTO "ChatMessage" (id, "chatId", role, parts, "createdAt", "updatedAt")
       SELECT $1::text || '-' || n, $1::text,
              CASE WHEN n % 2 = 1 THEN 'user' ELSE 'assistant' END,
              jsonb_build_array(
                jsonb_build_object('type', 'text', 'text', 'Message ' || n)
              ),
              CURRENT_TIMESTAMP - ($2::int - n) * INTERVAL '1 second',
              CURRENT_TIMESTAMP
       FROM generate_series(1, $2::int) AS n`,
      [SEEDED_CHAT_ID, messageCount],
    );
  });
  return SEEDED_CHAT_ID;
}

/** Adds a routine whose chat holds the given runs, with new results. */
export async function seedRoutineThread(
  emailAccountId: string,
  runs: RoutineRunData[],
) {
  const [{ name }] = runs;
  await withClient(async (client) => {
    await client.query(
      `INSERT INTO "Chat"
         (id, "emailAccountId", name, "hasUnread", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [SEEDED_CHAT_ID, emailAccountId, name],
    );
    for (const [index, run] of runs.entries()) {
      await client.query(
        `INSERT INTO "ChatMessage" (id, "chatId", role, parts, "createdAt", "updatedAt")
         VALUES ($1, $2, 'assistant', $3::jsonb, $4, $4)`,
        [
          `${SEEDED_CHAT_ID}-run-${index}`,
          SEEDED_CHAT_ID,
          JSON.stringify([
            { type: "data-routineRun", data: run },
            { type: "text", text: run.headline },
          ]),
          run.ranAt,
        ],
      );
    }
    await client.query(
      `INSERT INTO "AutomationJob"
         (id, name, enabled, "cronExpression", "nextRunAt", "sendEmail",
          "sendToChat", "chatId", "emailAccountId", "createdAt", "updatedAt")
       VALUES ('playwright-thread-routine', $1, true, '0 8 * * 1-5',
               CURRENT_TIMESTAMP + INTERVAL '1 day', false, false, $2, $3,
               CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [name, SEEDED_CHAT_ID, emailAccountId],
    );
  });
}

export async function hasUnreadResults() {
  return withClient(async (client) => {
    const result = await client.query<{ hasUnread: boolean }>(
      `SELECT "hasUnread" FROM "Chat" WHERE id = $1`,
      [SEEDED_CHAT_ID],
    );
    return result.rows[0]?.hasUnread;
  });
}

/** Moves the main chat's messages back in time, as if the user stepped away. */
export async function ageMainChat(emailAccountId: string, interval: string) {
  await withClient((client) =>
    client.query(
      `UPDATE "ChatMessage" SET "createdAt" = "createdAt" - $2::interval
       WHERE "chatId" = (
         SELECT id FROM "Chat" WHERE "mainForEmailAccountId" = $1
       )`,
      [emailAccountId, interval],
    ),
  );
}

/** Every chat of the account, so the main chat starts out blank again. */
export async function deleteAllChats(emailAccountId: string) {
  await withClient((client) =>
    client.query(`DELETE FROM "Chat" WHERE "emailAccountId" = $1`, [
      emailAccountId,
    ]),
  );
}

export function getChatTab(page: Page, name: string) {
  return page
    .getByRole("navigation", { name: "Chats" })
    .getByRole("button", { name });
}

export async function cleanupSeededChat() {
  await withClient(deleteSeededChat);
}

export async function getChatState(emailAccountId: string) {
  return withClient(async (client) => {
    const result = await client.query<{
      isDeleted: boolean;
      name: string | null;
    }>(
      `SELECT name, "deletedAt" IS NOT NULL AS "isDeleted"
       FROM "Chat"
       WHERE id = $1 AND "emailAccountId" = $2`,
      [SEEDED_CHAT_ID, emailAccountId],
    );
    return result.rows[0];
  });
}

async function deleteSeededChat(client: Client) {
  await client.query(`DELETE FROM "Chat" WHERE id = $1`, [SEEDED_CHAT_ID]);
}

async function withClient<T>(run: (client: Client) => Promise<T>) {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}
