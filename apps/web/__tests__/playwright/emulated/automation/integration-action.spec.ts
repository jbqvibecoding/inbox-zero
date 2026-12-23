import { expect, type Locator, type Page } from "@playwright/test";
import { Client } from "pg";
import { test } from "../playwright-test";
import { getEmailAccountId } from "../account-test-helpers";
import {
  allowMcpAppChanges,
  connectMcpApp,
  disconnectMcpApp,
} from "../mcp-app-test-helpers";
import { capturePlaywrightCheckpoint } from "../playwright-evidence";
import {
  cleanupApprovals,
  expectVisibleAfterTransientFetch,
  getApprovalStates,
  markAutomationOnboardingViewed,
  seedPendingLinearIssue,
} from "./automation-tabs-test-helpers";

const RULE_NAME = "Playwright integration rule";

let emailAccountIdForCleanup: string | undefined;

test.afterEach(async () => {
  await cleanupApprovals();
  if (!emailAccountIdForCleanup) return;
  await deleteRule(emailAccountIdForCleanup);
  await disconnectMcpApp(emailAccountIdForCleanup, "todoist");
  await disconnectMcpApp(emailAccountIdForCleanup, "linear");
  emailAccountIdForCleanup = undefined;
});

test("configures and persists a Todoist rule action", async ({ page }) => {
  test.setTimeout(360_000);
  const emailAccountId = await getEmailAccountId(page);
  emailAccountIdForCleanup = emailAccountId;
  await deleteRule(emailAccountId);
  await connectMcpApp(emailAccountId, "todoist");

  const createDialog = await openCreateRuleDialog(page, emailAccountId);
  await chooseAction(page, createDialog, "Add Todoist task");

  const taskField = createDialog.getByPlaceholder(
    "AI writes a short action item from the email",
  );
  const descriptionField = createDialog.getByPlaceholder(
    "AI writes one line of context",
  );
  await expect(taskField).toBeVisible({ timeout: 60_000 });
  await taskField.fill("Review the request");
  await descriptionField.fill("Check the email and decide on next steps");

  const projectSelect = getLabeledSelect(createDialog, "Project");
  await projectSelect.click();
  await page.getByRole("option", { name: "Work", exact: true }).click();
  const dueDateSelect = getLabeledSelect(createDialog, "Due date");
  await dueDateSelect.click();
  await page.getByRole("option", { name: "Tomorrow", exact: true }).click();

  await createDialog.getByRole("button", { name: "Create" }).click();
  await expect
    .poll(() => getRuleAction(emailAccountId), { timeout: 120_000 })
    .toEqual({
      integrationArgs: {
        content: "Review the request",
        description: "Check the email and decide on next steps",
        dueString: "tomorrow",
        projectId: "6X7rM8997g3RQmvh",
        projectName: "Work",
      },
      integrationName: "todoist",
      integrationToolName: "add-tasks",
      requireApproval: false,
      type: "INTEGRATION",
    });

  await page.reload();
  const editDialog = await openEditRuleDialog(page);
  await expect(editDialog.getByRole("combobox").first()).toContainText(
    "Add Todoist task",
  );
  await expect(
    editDialog.getByPlaceholder("AI writes a short action item from the email"),
  ).toHaveValue("Review the request");
  await expect(getLabeledSelect(editDialog, "Project")).toContainText("Work");
  await expect(getLabeledSelect(editDialog, "Due date")).toContainText(
    "Tomorrow",
  );
});

test("creates a Linear rule action that asks first, once changes are allowed", async ({
  page,
}, testInfo) => {
  test.setTimeout(360_000);
  const emailAccountId = await getEmailAccountId(page);
  emailAccountIdForCleanup = emailAccountId;
  await deleteRule(emailAccountId);
  await connectMcpApp(emailAccountId, "linear");

  const createDialog = await openCreateRuleDialog(page, emailAccountId);
  await chooseAction(page, createDialog, "Create Linear issue");
  await expect(
    createDialog.getByText(
      "Linear doesn't allow changes yet. Allow them to use this action.",
    ),
  ).toBeVisible({ timeout: 60_000 });
  await expect(
    createDialog.getByRole("button", { name: "Allow changes" }),
  ).toBeVisible();
  await capturePlaywrightCheckpoint(page, testInfo, "linear-rule-read-only");

  // The consent screen has its own tab, so the unsaved rule is still here
  // when the user comes back to this one
  await allowMcpAppChanges(emailAccountId, "linear");
  const teamSelect = getLabeledSelect(createDialog, "Team");
  await expect(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(teamSelect).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 60_000 });
  await expect(teamSelect).toContainText("Choose a team");
  await expect(
    createDialog.getByText(/waits in Rules → Approvals until you approve it/),
  ).toBeVisible();

  await createDialog.getByRole("button", { name: "Create" }).click();
  await expect(
    createDialog.getByText("Please enter a value for team").first(),
  ).toBeVisible();
  await teamSelect.scrollIntoViewIfNeeded();
  await capturePlaywrightCheckpoint(page, testInfo, "linear-rule-no-team");

  await teamSelect.click();
  await page.getByRole("option", { name: "Engineering", exact: true }).click();
  await expect(
    createDialog.getByText("Please enter a value for team"),
  ).toHaveCount(0);
  await capturePlaywrightCheckpoint(page, testInfo, "linear-rule-ready");
  await createDialog.getByRole("button", { name: "Create" }).click();
  await expect
    .poll(() => getRuleAction(emailAccountId), { timeout: 120_000 })
    .toEqual({
      integrationArgs: {
        team: "9cfb482a-81e3-4154-b5b9-2c805e70a02d",
        teamName: "Engineering",
      },
      integrationName: "linear",
      integrationToolName: "save_issue",
      requireApproval: true,
      type: "INTEGRATION",
    });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const editDialog = await openEditRuleDialog(page);
  await expect(editDialog.getByRole("combobox").first()).toContainText(
    "Create Linear issue",
  );
  const savedTeam = getLabeledSelect(editDialog, "Team");
  await expect(savedTeam).toContainText("Engineering");
  await savedTeam.scrollIntoViewIfNeeded();
  await capturePlaywrightCheckpoint(page, testInfo, "linear-rule-phone");
});

test("shows all of a Linear issue before creating it", async ({
  page,
}, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  emailAccountIdForCleanup = emailAccountId;
  await connectMcpApp(emailAccountId, "linear", { canWrite: true });
  await seedPendingLinearIssue(emailAccountId);
  await markAutomationOnboardingViewed(page);

  await page.goto(`/${emailAccountId}/automation?tab=approvals`);
  const row = page.getByRole("row").filter({ hasText: "Create Linear issue" });
  await expectVisibleAfterTransientFetch(page, row);
  await expect(row).toContainText("Team: Engineering");
  await expect(row).toContainText("Title: Fix the login page");
  await expect(row).toContainText(
    "Description: Two customers can't sign in since this morning.",
  );
  await capturePlaywrightCheckpoint(page, testInfo, "linear-approval");

  await row.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.poll(getApprovalStates, { timeout: 120_000 }).toEqual({
    INTEGRATION: {
      type: "INTEGRATION",
      approvalStatus: "APPROVED",
      executionStatus: "SUCCEEDED",
    },
  });
});

async function openCreateRuleDialog(page: Page, emailAccountId: string) {
  await markAutomationOnboardingViewed(page);
  await page.goto(`/${emailAccountId}/automation`);
  await expectVisibleAfterTransientFetch(
    page,
    page.getByRole("heading", { name: "AI Assistant", exact: true }),
  );
  const integrationsResponse = await page.request.get("/api/mcp/integrations", {
    headers: { "x-email-account-id": emailAccountId },
  });
  expect(integrationsResponse.ok()).toBe(true);

  const addRuleManually = page.getByRole("button", {
    name: "Add rule manually",
  });
  await expect(async () => {
    if (await addRuleManually.isVisible()) return;
    await page.getByRole("button", { name: "Add Rule" }).click();
    await expect(addRuleManually).toBeVisible({ timeout: 5000 });
  }).toPass({ timeout: 30_000 });
  await addRuleManually.click();

  const createDialog = page.getByRole("dialog", { name: "Create Rule" });
  await expect(createDialog).toBeVisible();
  await createDialog
    .getByPlaceholder(
      "e.g. Newsletters, regular content from publications, blogs, or services I've subscribed to",
    )
    .fill("Emails that contain a task I need to complete");
  await createDialog
    .getByRole("textbox", { name: "Rule name" })
    .fill(RULE_NAME);
  return createDialog;
}

async function openEditRuleDialog(page: Page) {
  const ruleRow = page.getByRole("row").filter({ hasText: RULE_NAME });
  await expect(ruleRow).toBeVisible({ timeout: 60_000 });
  await ruleRow.getByRole("button", { name: "Toggle menu" }).click();
  await page.getByRole("menuitem", { name: "Edit manually" }).click();
  return page.getByRole("dialog", { name: "Edit Rule" });
}

async function chooseAction(page: Page, dialog: Locator, name: string) {
  await dialog.getByRole("combobox").first().click();
  await page.getByRole("option", { name }).click();
}

function getLabeledSelect(dialog: Locator, label: string) {
  return dialog
    .getByText(label, { exact: true })
    .locator("..")
    .getByRole("combobox");
}

async function getRuleAction(emailAccountId: string) {
  return withClient(async (client) => {
    const result = await client.query(
      `SELECT a.type::text,
              a."integrationName",
              a."integrationToolName",
              a."integrationArgs",
              a."requireApproval"
       FROM "Rule" r
       JOIN "Action" a ON a."ruleId" = r.id
       WHERE r."emailAccountId" = $1 AND r.name = $2
       ORDER BY a.id
       LIMIT 1`,
      [emailAccountId, RULE_NAME],
    );
    return result.rows[0];
  });
}

async function deleteRule(emailAccountId: string) {
  await withClient((client) =>
    client.query(
      `DELETE FROM "Rule" WHERE "emailAccountId" = $1 AND name = $2`,
      [emailAccountId, RULE_NAME],
    ),
  );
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
