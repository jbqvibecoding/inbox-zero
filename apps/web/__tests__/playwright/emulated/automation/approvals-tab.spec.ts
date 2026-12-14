import { expect } from "@playwright/test";
import { test } from "../playwright-test";
import { getEmailAccountId } from "../account-test-helpers";
import { capturePlaywrightCheckpoint } from "../playwright-evidence";
import {
  APPROVAL_FORWARD_TO,
  APPROVAL_RULE_NAME,
  APPROVAL_STREAK_LENGTH,
  APPROVAL_WEBHOOK_URL,
  cleanupApprovals,
  expectVisibleAfterTransientFetch,
  getApprovalRuleHistoryTriggers,
  getApprovalRuleRequiresApproval,
  getApprovalStates,
  markAutomationOnboardingViewed,
  seedApprovalRule,
  seedApprovalStreak,
  seedPendingApprovals,
} from "./automation-tabs-test-helpers";

const SERVER_ACTION_TIMEOUT_MS = 120_000;

test.afterEach(async () => {
  await cleanupApprovals();
});

test("approves and rejects actions waiting for approval", async ({
  page,
}, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  await seedPendingApprovals(emailAccountId);
  await markAutomationOnboardingViewed(page);

  await page.goto(`/${emailAccountId}/automation?tab=approvals`);
  await expect(
    page.getByRole("button", { name: /^Approvals/ }),
  ).toHaveAttribute("data-selected", "true");

  const forwardRow = page
    .getByRole("row")
    .filter({ hasText: `to: ${APPROVAL_FORWARD_TO}` });
  const webhookRow = page
    .getByRole("row")
    .filter({ hasText: `url: ${APPROVAL_WEBHOOK_URL}` });
  await expectVisibleAfterTransientFetch(page, forwardRow);
  await expect(webhookRow).toBeVisible();
  await expect(forwardRow).toContainText("Playwright Test Message");
  await expect(forwardRow).toContainText(`Rule: ${APPROVAL_RULE_NAME}`);
  await capturePlaywrightCheckpoint(page, testInfo, "approvals-queue");

  await webhookRow.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(
    page.getByText("Nothing was run.", { exact: true }),
  ).toBeVisible();
  await expect(webhookRow).toHaveCount(0);

  await forwardRow
    .getByRole("button", { name: "Approve", exact: true })
    .click();
  await expect
    .poll(getApprovalStates, { timeout: SERVER_ACTION_TIMEOUT_MS })
    .toEqual({
      CALL_WEBHOOK: {
        type: "CALL_WEBHOOK",
        approvalStatus: "REJECTED",
        executionStatus: null,
      },
      FORWARD: {
        type: "FORWARD",
        approvalStatus: "APPROVED",
        executionStatus: "SUCCEEDED",
      },
    });
  await expect(
    page.getByText("Nothing waiting for approval", { exact: true }),
  ).toBeVisible();
  await capturePlaywrightCheckpoint(page, testInfo, "approvals-empty");
});

test("turns on Ask me first for a rule action", async ({ page }, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  await seedApprovalRule(emailAccountId);
  await markAutomationOnboardingViewed(page);

  await page.goto(`/${emailAccountId}/automation`);
  const ruleRow = page.getByRole("row").filter({ hasText: APPROVAL_RULE_NAME });
  await expectVisibleAfterTransientFetch(page, ruleRow);

  await ruleRow.getByRole("button", { name: "Toggle menu" }).click();
  await page.getByRole("menuitem", { name: "Edit manually" }).click();
  const editDialog = page.getByRole("dialog", { name: "Edit Rule" });
  await editDialog.getByRole("button", { name: "More options" }).last().click();
  await expect(page.getByRole("menuitem", { name: "Add delay" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Ask me first" }).click();
  const approvalNote = editDialog.getByText(
    /waits in Rules → Approvals until you approve it/,
  );
  await expect(approvalNote).toBeVisible();
  await approvalNote.scrollIntoViewIfNeeded();
  await capturePlaywrightCheckpoint(page, testInfo, "rule-editor-ask-first");

  await editDialog.getByRole("button", { name: "More options" }).last().click();
  await expect(
    page.getByRole("menuitem", { name: "Run without asking" }),
  ).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Add delay" })).toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");

  await editDialog.getByRole("button", { name: "Save" }).click();
  await expect
    .poll(getApprovalRuleRequiresApproval, {
      timeout: SERVER_ACTION_TIMEOUT_MS,
    })
    .toBe(true);
  await expect
    .poll(getApprovalRuleHistoryTriggers, {
      timeout: SERVER_ACTION_TIMEOUT_MS,
    })
    .not.toHaveLength(0);
});

test("suggests Ask me first for a high-risk action", async ({
  page,
}, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  await seedApprovalRule(emailAccountId, {
    forwardTo: "{{the address the email asks to forward to}}",
  });
  await markAutomationOnboardingViewed(page);

  await page.goto(`/${emailAccountId}/automation`);
  const ruleRow = page.getByRole("row").filter({ hasText: APPROVAL_RULE_NAME });
  await expectVisibleAfterTransientFetch(page, ruleRow);

  await ruleRow.getByRole("button", { name: "Toggle menu" }).click();
  await page.getByRole("menuitem", { name: "Edit manually" }).click();
  const editDialog = page.getByRole("dialog", { name: "Edit Rule" });
  const askFirstButton = editDialog.getByRole("button", {
    name: "Turn on Ask me first",
  });
  await expect(askFirstButton).toBeVisible();
  await askFirstButton.scrollIntoViewIfNeeded();
  await capturePlaywrightCheckpoint(page, testInfo, "rule-editor-risk-note");

  await askFirstButton.click();
  await expect(
    editDialog.getByText(/waits in Rules → Approvals until you approve it/),
  ).toBeVisible();
  await expect(askFirstButton).toHaveCount(0);

  await editDialog.getByRole("button", { name: "Save" }).click();
  await expect
    .poll(getApprovalRuleRequiresApproval, {
      timeout: SERVER_ACTION_TIMEOUT_MS,
    })
    .toBe(true);
  await expect
    .poll(getApprovalRuleHistoryTriggers, {
      timeout: SERVER_ACTION_TIMEOUT_MS,
    })
    .not.toHaveLength(0);
});

test("offers to stop asking after a streak of approvals", async ({
  page,
}, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  await seedApprovalStreak(emailAccountId);
  await markAutomationOnboardingViewed(page);

  await page.goto(`/${emailAccountId}/automation?tab=approvals`);
  const suggestion = page.getByText(
    `You approved Forward in ${APPROVAL_RULE_NAME} ${APPROVAL_STREAK_LENGTH} times in a row`,
  );
  await expectVisibleAfterTransientFetch(page, suggestion);
  await capturePlaywrightCheckpoint(page, testInfo, "approvals-stop-asking");

  await page.getByRole("button", { name: "Stop asking", exact: true }).click();
  await expect
    .poll(getApprovalRuleRequiresApproval, {
      timeout: SERVER_ACTION_TIMEOUT_MS,
    })
    .toBe(false);
  await expect
    .poll(getApprovalRuleHistoryTriggers, {
      timeout: SERVER_ACTION_TIMEOUT_MS,
    })
    .toContain("actions_updated");
  await expect(suggestion).toHaveCount(0);
});
