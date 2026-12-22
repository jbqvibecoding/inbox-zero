import { expect } from "@playwright/test";
import { Client } from "pg";
import { test } from "../playwright-test";
import { getEmailAccountId } from "../account-test-helpers";
import { capturePlaywrightCheckpoint } from "../playwright-evidence";
import { markAssistantOnboardingViewed } from "../channels/channels-test-helpers";

const CHAT_ID = "playwright-about-you-chat";
const CHAT_MEMORY_ID = "playwright-about-you-chat-memory";
const REPLY_MEMORY_ID = "playwright-about-you-reply-memory";
const PREFERENCE_MEMORY_ID = "playwright-about-you-preference";
const CHAT_MEMORY = "I prefer morning meetings.";
const UPDATED_CHAT_MEMORY = "I prefer meetings before 11am.";
const REPLY_MEMORY = "Acme's renewal price is $49 per seat.";
const LEARNED_STYLE = "Short, friendly replies that end with Thanks!";

test.use({ timezoneId: "UTC" });

let seededEmailAccountId: string | undefined;

test.afterEach(async () => {
  if (seededEmailAccountId) await cleanupAboutYou(seededEmailAccountId);
});

test("shows what the assistant learned and lets you fix it", async ({
  page,
}, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  seededEmailAccountId = emailAccountId;
  await seedAboutYou(emailAccountId);
  await markAssistantOnboardingViewed(page);

  await page.goto(`/${emailAccountId}/channels`);
  await page.getByRole("link", { name: "About you", exact: true }).click();
  // The dev server compiles the page on its first visit.
  await expect(page).toHaveURL(new RegExp(`/${emailAccountId}/about-you$`), {
    timeout: 60_000,
  });
  await expect(
    page.getByRole("heading", { name: "About you", exact: true }),
  ).toBeVisible();

  const chatRow = page.locator('[data-slot="item"]', { hasText: CHAT_MEMORY });
  const replyRow = page.locator('[data-slot="item"]', {
    hasText: REPLY_MEMORY,
  });
  await expect(page.getByText(LEARNED_STYLE)).toBeVisible({ timeout: 60_000 });
  await expect(
    page.getByText("Based on 1 preference picked up from your edits."),
  ).toBeVisible();
  await expect(replyRow.getByText("acme.example")).toBeVisible();
  await expect(
    chatRow.getByRole("link", { name: "Open chat" }),
  ).toHaveAttribute("href", `/${emailAccountId}/assistant?chatId=${CHAT_ID}`);
  await expect(page.getByText("Last tidied Dec 21, 2026.")).toBeVisible();
  await capturePlaywrightCheckpoint(page, testInfo, "about-you");
  await capturePlaywrightCheckpoint(
    page.locator("section", {
      has: page.getByRole("heading", { name: "Learned from your replies" }),
    }),
    testInfo,
    "about-you-learned-from-replies",
  );

  await chatRow.getByRole("button", { name: "Edit" }).click();
  const editDialog = page.getByRole("dialog", { name: "Edit memory" });
  await editDialog.getByRole("textbox").fill(UPDATED_CHAT_MEMORY);
  await editDialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Memory updated.")).toBeVisible();
  await expect(
    page.locator('[data-slot="item"]', { hasText: UPDATED_CHAT_MEMORY }),
  ).toBeVisible();

  await replyRow.getByRole("button", { name: "Delete" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(page.getByText("Memory deleted.")).toBeVisible();
  await expect(replyRow).toHaveCount(0);
  // An error boundary also removes the row, so check the rest of the page.
  await expect(page.getByText(LEARNED_STYLE)).toBeVisible();

  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Reset" })
    .click();
  await expect(page.getByText("Learned writing style reset.")).toBeVisible();
  await expect(page.getByText("Nothing learned yet.")).toBeVisible();
  await expect(
    page.locator('[data-slot="item"]', { hasText: UPDATED_CHAT_MEMORY }),
  ).toBeVisible();
  await capturePlaywrightCheckpoint(page, testInfo, "about-you-after-changes");

  await expect
    .poll(() => getAboutYouState(emailAccountId))
    .toEqual({
      chatMemory: UPDATED_CHAT_MEMORY,
      replyMemoryCount: 0,
      learnedWritingStyle: null,
    });
});

async function seedAboutYou(emailAccountId: string) {
  await withDatabase(async (client) => {
    await deleteSeededState(client, emailAccountId);
    await client.query(
      `INSERT INTO "Chat" (id, name, "emailAccountId", "createdAt", "updatedAt")
       VALUES ($1, 'Meeting preferences', $2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [CHAT_ID, emailAccountId],
    );
    await client.query(
      `INSERT INTO "ChatMemory"
         (id, content, "chatId", "emailAccountId", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [CHAT_MEMORY_ID, CHAT_MEMORY, CHAT_ID, emailAccountId],
    );
    await client.query(
      `INSERT INTO "ReplyMemory"
         (id, content, kind, "scopeType", "scopeValue", "isLearnedStyleEvidence",
          "emailAccountId", "createdAt", "updatedAt")
       VALUES ($1, $2, 'FACT', 'DOMAIN', 'acme.example', false, $3,
               CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
              ($4, 'Keeps replies short', 'PREFERENCE', 'GLOBAL', '', true, $3,
               CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [REPLY_MEMORY_ID, REPLY_MEMORY, emailAccountId, PREFERENCE_MEMORY_ID],
    );
    await client.query(
      `UPDATE "EmailAccount"
       SET "learnedWritingStyle" = $1,
           "chatMemoriesTidiedAt" = '2026-12-21T04:30:00Z'
       WHERE id = $2`,
      [LEARNED_STYLE, emailAccountId],
    );
  });
}

async function cleanupAboutYou(emailAccountId: string) {
  await withDatabase((client) => deleteSeededState(client, emailAccountId));
}

async function deleteSeededState(client: Client, emailAccountId: string) {
  await client.query(`DELETE FROM "ChatMemory" WHERE id = $1`, [
    CHAT_MEMORY_ID,
  ]);
  await client.query(`DELETE FROM "ReplyMemory" WHERE id = ANY($1)`, [
    [REPLY_MEMORY_ID, PREFERENCE_MEMORY_ID],
  ]);
  await client.query(`DELETE FROM "Chat" WHERE id = $1`, [CHAT_ID]);
  await client.query(
    `UPDATE "EmailAccount"
     SET "learnedWritingStyle" = NULL, "chatMemoriesTidiedAt" = NULL
     WHERE id = $1`,
    [emailAccountId],
  );
}

async function getAboutYouState(emailAccountId: string) {
  return withDatabase(async (client) => {
    const chatMemory = await client.query<{ content: string }>(
      `SELECT content FROM "ChatMemory" WHERE id = $1`,
      [CHAT_MEMORY_ID],
    );
    const replyMemories = await client.query<{ count: string }>(
      `SELECT count(*) FROM "ReplyMemory" WHERE id = ANY($1)`,
      [[REPLY_MEMORY_ID, PREFERENCE_MEMORY_ID]],
    );
    const emailAccount = await client.query<{
      learnedWritingStyle: string | null;
    }>(`SELECT "learnedWritingStyle" FROM "EmailAccount" WHERE id = $1`, [
      emailAccountId,
    ]);

    return {
      chatMemory: chatMemory.rows[0]?.content,
      replyMemoryCount: Number(replyMemories.rows[0]?.count),
      learnedWritingStyle: emailAccount.rows[0]?.learnedWritingStyle,
    };
  });
}

async function withDatabase<T>(run: (client: Client) => Promise<T>) {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}
