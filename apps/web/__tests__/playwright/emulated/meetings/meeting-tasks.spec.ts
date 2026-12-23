import { expect } from "@playwright/test";
import { test } from "../playwright-test";
import {
  allowMcpAppChanges,
  connectMcpApp,
  disconnectMcpApp,
} from "../mcp-app-test-helpers";
import { capturePlaywrightCheckpoint } from "../playwright-evidence";
import {
  cleanUpMeetingBotFixture,
  type MeetingBotFixture,
  openMeetings,
  prepareMeetingBotFixture,
} from "./meeting-bot-test-helpers";

const FIRST_ITEM = "Prepare the customer announcement.";
const SECOND_ITEM =
  "Go through the release checklist with the support team before the launch on Friday.";

let fixture: MeetingBotFixture | undefined;

test.beforeEach(async ({ page }) => {
  fixture = undefined;
  fixture = await prepareMeetingBotFixture(page, { isEnabled: true });
});

test.afterEach(async () => {
  if (!fixture) return;
  await disconnectMcpApp(fixture.emailAccountId, "linear");
  await disconnectMcpApp(fixture.emailAccountId, "todoist");
  await cleanUpMeetingBotFixture(fixture);
});

test("creates Linear issues from the action items the user ticks", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  if (!fixture) throw new Error("The Meeting Bot fixture was not prepared");
  const { emailAccountId } = fixture;
  await connectMcpApp(emailAccountId, "linear");

  await openMeetings(page, fixture);
  await page
    .getByRole("button", { name: "Recorded product review" })
    .click({ timeout: 60_000 });
  const meetingDialog = page.getByRole("dialog", {
    name: "Recorded product review",
  });
  await meetingDialog.getByRole("button", { name: "Create tasks" }).click();

  const tasksDialog = page.getByRole("dialog", { name: "Create tasks" });
  await expect(
    tasksDialog.getByText(
      "Linear doesn't allow changes yet. Allow them to create tasks there.",
    ),
  ).toBeVisible({ timeout: 60_000 });
  await capturePlaywrightCheckpoint(page, testInfo, "meeting-tasks-read-only");

  await allowMcpAppChanges(emailAccountId, "linear");
  const teamSelect = tasksDialog.getByRole("combobox", { name: "Team" });
  await expect(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(teamSelect).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 60_000 });

  // Nothing can be created before a team is chosen
  await expect(
    tasksDialog.getByRole("button", { name: "Create 2 tasks" }),
  ).toBeDisabled();
  await teamSelect.click();
  await page.getByRole("option", { name: "Design", exact: true }).click();

  await tasksDialog
    .getByRole("textbox", { name: `Title for "${FIRST_ITEM}"` })
    .fill("Write the launch announcement");
  await tasksDialog
    .getByRole("checkbox", { name: `Create a task for "${SECOND_ITEM}"` })
    .click();
  await capturePlaywrightCheckpoint(page, testInfo, "meeting-tasks-form");
  await tasksDialog.getByRole("button", { name: "Create 1 task" }).click();

  await expect(
    page.getByText("Created 1 task in Linear", { exact: true }),
  ).toBeVisible({ timeout: 120_000 });
  await expect(tasksDialog).toHaveCount(0);
  const issueLinks = meetingDialog.getByRole("link", {
    name: "Open in Linear",
  });
  await expect(issueLinks).toHaveCount(1);
  await expect(issueLinks).toHaveAttribute(
    "href",
    /^https:\/\/linear\.app\/acme\/issue\/ENG-\d+$/,
  );
  await capturePlaywrightCheckpoint(page, testInfo, "meeting-tasks-created");

  // The created item can't be sent to Linear again
  await page.setViewportSize({ width: 390, height: 844 });
  await meetingDialog.getByRole("button", { name: "Create tasks" }).click();
  await expect(
    tasksDialog.getByRole("checkbox", {
      name: `Create a task for "${FIRST_ITEM}"`,
    }),
  ).toBeDisabled();
  await expect(
    tasksDialog.getByRole("button", { name: "Create 1 task" }),
  ).toBeVisible();
  await capturePlaywrightCheckpoint(page, testInfo, "meeting-tasks-phone");

  await tasksDialog.getByRole("combobox", { name: "Create in" }).click();
  await page.getByRole("option", { name: "Todoist", exact: true }).click();
  await expect(
    tasksDialog.getByText(
      "Todoist isn't connected. Connect it to create tasks there.",
    ),
  ).toBeVisible();
  await expect(
    tasksDialog.getByRole("button", { name: "Connect Todoist" }),
  ).toBeVisible();
});

test("adds every action item to the Todoist inbox by default", async ({
  page,
}) => {
  test.setTimeout(300_000);
  if (!fixture) throw new Error("The Meeting Bot fixture was not prepared");
  await connectMcpApp(fixture.emailAccountId, "todoist");

  await openMeetings(page, fixture);
  await page
    .getByRole("button", { name: "Recorded product review" })
    .click({ timeout: 60_000 });
  const meetingDialog = page.getByRole("dialog", {
    name: "Recorded product review",
  });
  await meetingDialog.getByRole("button", { name: "Create tasks" }).click();

  const tasksDialog = page.getByRole("dialog", { name: "Create tasks" });
  await expect(
    tasksDialog.getByRole("combobox", { name: "Project" }),
  ).toContainText("Inbox", { timeout: 60_000 });
  await tasksDialog.getByRole("button", { name: "Create 2 tasks" }).click();

  await expect(
    page.getByText("Created 2 tasks in Todoist", { exact: true }),
  ).toBeVisible({ timeout: 120_000 });
  await expect(
    meetingDialog.getByRole("link", { name: "Open in Todoist" }),
  ).toHaveCount(2);
});
