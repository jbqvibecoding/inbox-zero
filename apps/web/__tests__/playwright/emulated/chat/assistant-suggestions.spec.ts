import { expect, type Page } from "@playwright/test";
import { Client } from "pg";
import { test } from "../playwright-test";
import { getEmailAccountId } from "../account-test-helpers";
import { capturePlaywrightCheckpoint } from "../playwright-evidence";
import {
  cleanupRoutinesFixture,
  markAutomationOnboardingViewed,
  prepareRoutinesFixture,
  type RoutinesFixture,
} from "../automation/automation-tabs-test-helpers";

const RULE_ID = "playwright-suggestions-rule";
const RULE_NAME = "Shop newsletters";
// Newest first, the order the canned message lists senders in.
const CORRECTED_SENDERS = [
  "orders@shop.example",
  "receipts@shop.example",
  "returns@shop.example",
];
const FIX_MESSAGE = `My "${RULE_NAME}" rule labeled 3 emails in the last two weeks that I then unlabeled. They were from orders@shop.example, receipts@shop.example and 1 other. Help me fix the rule so it stops matching emails like these.`;
const PATTERN_ID = "playwright-suggestions-pattern";
const PATTERN_TITLE = "Forward invoices to Maria";
const PATTERN_OBSERVATION =
  "You forwarded 5 invoices to maria@lopezco.example in the last month.";
const PATTERN_RULE_REQUEST =
  "When I receive an invoice, forward it to maria@lopezco.example.";
const EMULATED_REPLY = "Emulated response.";

test.use({ timezoneId: "UTC" });

let fixture: RoutinesFixture | undefined;
let chatsCreatedAfter: Date | undefined;

test.afterEach(async () => {
  if (!fixture) return;
  await cleanupSuggestions(fixture.emailAccountId, chatsCreatedAfter);
  await cleanupRoutinesFixture(fixture);
  fixture = undefined;
  chatsCreatedAfter = undefined;
});

test("shows what the assistant noticed on a new chat and acts on it", async ({
  page,
}, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  fixture = await prepareRoutinesFixture(emailAccountId);
  chatsCreatedAfter = new Date();
  await seedSuggestions(emailAccountId);
  await markAutomationOnboardingViewed(page);

  await page.goto(`/${emailAccountId}/assistant`);
  const ruleCard = getCard(
    page,
    `“${RULE_NAME}” keeps labeling emails you unlabel`,
  );
  const patternCard = getCard(page, PATTERN_TITLE);
  const briefingCard = getCard(page, "Get a morning briefing");
  // The dev server compiles the page and the feed route on the first visit.
  await expect(ruleCard).toBeVisible({ timeout: 60_000 });
  await expect(ruleCard).toContainText(
    "You removed its label from 3 emails in the last 2 weeks.",
  );
  await expect(patternCard).toContainText(PATTERN_OBSERVATION);
  await expect(briefingCard).toBeVisible();
  await expect(getFeed(page).getByRole("listitem")).toHaveCount(3);
  await capturePlaywrightCheckpoint(page, testInfo, "chat-suggestions");

  await briefingCard.getByRole("button", { name: "Not now" }).click();
  await expect(briefingCard).toBeHidden();
  await expect
    .poll(() => getDismissalKeys(emailAccountId))
    .toEqual(["morning-briefing"]);

  await patternCard.getByRole("button", { name: "Set it up" }).click();
  const conversation = page.getByRole("log");
  await expect(
    conversation.getByText(`Create a rule: ${PATTERN_RULE_REQUEST}`),
  ).toBeVisible();
  await expect(conversation.getByText(EMULATED_REPLY)).toBeVisible({
    timeout: 60_000,
  });
  await expect.poll(() => getPatternStatus()).toBe("ACCEPTED");

  await page.getByRole("button", { name: "New Chat" }).click();
  await expect(ruleCard).toBeVisible();
  await expect(patternCard).toHaveCount(0);
  await ruleCard.getByRole("button", { name: "Fix with chat" }).click();
  await expect(conversation.getByText(FIX_MESSAGE)).toBeVisible();
  await expect(conversation.getByText(EMULATED_REPLY)).toBeVisible({
    timeout: 60_000,
  });
  await expect
    .poll(() => getDismissalKeys(emailAccountId))
    .toEqual(["morning-briefing", `rule-corrections:${RULE_ID}`]);

  // A fresh load reads the feed from the server, not the browser's copy.
  const feedLoaded = page.waitForResponse(
    (response) =>
      response.url().includes("/api/user/assistant/suggestions") &&
      response.ok(),
  );
  await page.goto(`/${emailAccountId}/assistant`);
  await feedLoaded;
  await expect(page.getByTestId("chat-input")).toBeVisible();
  for (const card of [ruleCard, patternCard, briefingCard]) {
    await expect(card).toHaveCount(0);
  }
});

test("opens the morning briefing template from its card", async ({
  page,
}, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  fixture = await prepareRoutinesFixture(emailAccountId);
  await markAutomationOnboardingViewed(page);

  await page.goto(`/${emailAccountId}/assistant`);
  const briefingCard = getCard(page, "Get a morning briefing");
  await expect(briefingCard).toBeVisible({ timeout: 60_000 });
  await briefingCard.getByRole("link", { name: "Set up" }).click();

  const dialog = page.getByRole("dialog", { name: "New routine" });
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue(
    "Morning briefing",
    { timeout: 60_000 },
  );
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === `/${emailAccountId}/automation` &&
      url.searchParams.get("tab") === "routines" &&
      !url.searchParams.has("template"),
  );
  await capturePlaywrightCheckpoint(
    page,
    testInfo,
    "chat-suggestion-morning-briefing",
  );
});

function getFeed(page: Page) {
  return page.getByRole("region", { name: "Suggestions" });
}

function getCard(page: Page, title: string) {
  return getFeed(page).getByRole("listitem").filter({ hasText: title });
}

async function seedSuggestions(emailAccountId: string) {
  await withClient(async (client) => {
    await deleteSuggestions(client, emailAccountId);
    await client.query(
      `INSERT INTO "Rule"
         (id, name, enabled, automate, "runOnThreads", instructions,
          "emailAccountId", "createdAt", "updatedAt")
       VALUES ($1, $2, true, true, false, $3, $4,
               CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [RULE_ID, RULE_NAME, "Newsletters and promotions", emailAccountId],
    );
    for (const [index, sender] of CORRECTED_SENDERS.entries()) {
      await client.query(
        `INSERT INTO "ClassificationFeedback"
           (id, "createdAt", sender, "eventType", "ruleId",
            "emailAccountId", "threadId", "messageId")
         VALUES ($1, CURRENT_TIMESTAMP - make_interval(hours => $2::int), $3,
                 'LABEL_REMOVED', $4, $5, $6, $6)`,
        [
          `${RULE_ID}-feedback-${index}`,
          index + 1,
          sender,
          RULE_ID,
          emailAccountId,
          `${RULE_ID}-message-${index}`,
        ],
      );
    }
    await client.query(
      `INSERT INTO "AssistantPatternSuggestion"
         (id, "createdAt", title, observation, "ruleRequest",
          "evidenceMessageIds", status, "emailAccountId")
       VALUES ($1, CURRENT_TIMESTAMP, $2, $3, $4, $5, 'PENDING', $6)`,
      [
        PATTERN_ID,
        PATTERN_TITLE,
        PATTERN_OBSERVATION,
        PATTERN_RULE_REQUEST,
        ["sent-invoice-1", "sent-invoice-2", "sent-invoice-3"],
        emailAccountId,
      ],
    );
  });
}

async function getDismissalKeys(emailAccountId: string) {
  return withClient(async (client) => {
    const result = await client.query<{ key: string }>(
      `SELECT key FROM "AssistantSuggestionDismissal"
       WHERE "emailAccountId" = $1 ORDER BY key`,
      [emailAccountId],
    );
    return result.rows.map((row) => row.key);
  });
}

async function getPatternStatus() {
  return withClient(async (client) => {
    const result = await client.query<{ status: string }>(
      `SELECT status FROM "AssistantPatternSuggestion" WHERE id = $1`,
      [PATTERN_ID],
    );
    return result.rows[0]?.status;
  });
}

async function cleanupSuggestions(
  emailAccountId: string,
  chatsCreatedAfter: Date | undefined,
) {
  await withClient(async (client) => {
    await deleteSuggestions(client, emailAccountId);
    if (chatsCreatedAfter) {
      await client.query(
        `DELETE FROM "Chat" WHERE "emailAccountId" = $1 AND "createdAt" >= $2`,
        [emailAccountId, chatsCreatedAfter],
      );
    }
  });
}

async function deleteSuggestions(client: Client, emailAccountId: string) {
  await client.query(
    `DELETE FROM "AssistantPatternSuggestion" WHERE "emailAccountId" = $1`,
    [emailAccountId],
  );
  await client.query(
    `DELETE FROM "AssistantSuggestionDismissal" WHERE "emailAccountId" = $1`,
    [emailAccountId],
  );
  await client.query(`DELETE FROM "Rule" WHERE id = $1`, [RULE_ID]);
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
