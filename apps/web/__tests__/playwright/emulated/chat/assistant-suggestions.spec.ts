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
import { ageMainChat, deleteAllChats, getChatTab } from "./chat-test-helpers";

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

test.afterEach(async () => {
  if (!fixture) return;
  await cleanupSuggestions(fixture.emailAccountId);
  await deleteAllChats(fixture.emailAccountId);
  await cleanupRoutinesFixture(fixture);
  fixture = undefined;
});

test("shows what the assistant noticed in the main chat and acts on it", async ({
  page,
}, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  fixture = await prepareRoutinesFixture(emailAccountId);
  await deleteAllChats(emailAccountId);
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

  // Fixing a rule gets a thread of its own, which has no suggestions.
  await ruleCard.getByRole("button", { name: "Fix with chat" }).click();
  const conversation = page.getByRole("log");
  await expect(conversation.getByText(FIX_MESSAGE)).toBeVisible();
  await expect(conversation.getByText(EMULATED_REPLY)).toBeVisible({
    timeout: 60_000,
  });
  await expect(getFeed(page)).toHaveCount(0);
  await expect
    .poll(() => getDismissalKeys(emailAccountId))
    .toEqual([`rule-corrections:${RULE_ID}`]);

  await getChatTab(page, "Main chat").click();
  await expect(briefingCard).toBeVisible();
  await expect(ruleCard).toHaveCount(0);
  await patternCard.getByRole("button", { name: "Set it up" }).click();
  await expect(
    conversation.getByText(`Create a rule: ${PATTERN_RULE_REQUEST}`),
  ).toBeVisible();
  await expect(conversation.getByText(EMULATED_REPLY)).toBeVisible({
    timeout: 60_000,
  });
  await expect.poll(() => getPatternStatus()).toBe("ACCEPTED");
  await expect(getFeed(page)).toHaveCount(0);

  // Back after a break: what's left shows below the conversation.
  await ageMainChat(emailAccountId, "31 minutes");
  await page.goto(`/${emailAccountId}/assistant`);
  await expect(conversation.getByText(EMULATED_REPLY)).toBeVisible();
  await expect(briefingCard).toBeVisible();
  await expect(getFeed(page).getByRole("listitem")).toHaveCount(1);
  await capturePlaywrightCheckpoint(
    page,
    testInfo,
    "chat-suggestions-after-a-break",
  );

  await briefingCard.getByRole("button", { name: "Not now" }).click();
  await expect(getFeed(page)).toHaveCount(0);
  await expect
    .poll(() => getDismissalKeys(emailAccountId))
    .toEqual(["morning-briefing", `rule-corrections:${RULE_ID}`]);
});

test("opens the morning briefing template from its card", async ({
  page,
}, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  fixture = await prepareRoutinesFixture(emailAccountId);
  await deleteAllChats(emailAccountId);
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

async function cleanupSuggestions(emailAccountId: string) {
  await withClient((client) => deleteSuggestions(client, emailAccountId));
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
