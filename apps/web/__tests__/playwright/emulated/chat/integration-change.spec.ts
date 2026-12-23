import { expect, type Locator } from "@playwright/test";
import { test } from "../playwright-test";
import { getEmailAccountId } from "../account-test-helpers";
import {
  cleanupRoutinesFixture,
  prepareRoutinesFixture,
  type RoutinesFixture,
} from "../automation/automation-tabs-test-helpers";
import { resetLlmEmulator, scriptLlmReplies } from "../llm-test-helpers";
import {
  connectMcpApp,
  disconnectMcpApp,
  getLinearIssues,
} from "../mcp-app-test-helpers";
import { capturePlaywrightCheckpoint } from "../playwright-evidence";
import { deleteAllChats } from "./chat-test-helpers";

const ISSUE_TITLE = "Fix the login loop on Safari";

let fixture: RoutinesFixture | undefined;
let emailAccountId: string;

test.beforeEach(async ({ page }) => {
  fixture = undefined;
  emailAccountId = await getEmailAccountId(page);
  fixture = await prepareRoutinesFixture(emailAccountId); // For the Plus plan
  await deleteAllChats(emailAccountId);
  await connectMcpApp(emailAccountId, "linear", { canWrite: true });
});

test.afterEach(async () => {
  await resetLlmEmulator();
  if (!fixture) return;
  await disconnectMcpApp(emailAccountId, "linear");
  await deleteAllChats(emailAccountId);
  await cleanupRoutinesFixture(fixture);
});

test("creates a Linear issue only once the user confirms it", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  await scriptLlmReplies([
    {
      match: "Create a Linear issue",
      toolCall: {
        name: "askIntegrations",
        arguments: {
          request: `Create an issue in Engineering called "${ISSUE_TITLE}".`,
        },
      },
    },
    {
      match: "You carry out one request in the apps",
      toolCall: {
        name: "save_issue",
        arguments: {
          title: ISSUE_TITLE,
          team: "Engineering",
          description:
            "Two customers can't sign in on Safari 18. The page reloads forever after they enter their password. It worked until last week's release, and Chrome still works for both of them.\n\nSam from Acme needs a fix or a workaround before Friday, because their quarterly close starts then. Sam can join a call to show the problem.",
        },
      },
    },
    {
      match: "Nothing was written yet.",
      text: "An issue is ready to confirm.",
    },
    {
      match: "ready to confirm on the card",
      text: "The issue is ready. Confirm it on the card to create it.",
    },
  ]);

  await page.goto(`/${emailAccountId}/assistant`);
  const messageBox = page.getByTestId("chat-input");
  await messageBox.fill("Create a Linear issue for the login bug");
  await messageBox.press("Enter");

  const conversation = page.getByRole("log");
  await expect(
    conversation.getByRole("heading", { name: "Save issue in Linear" }),
  ).toBeVisible({ timeout: 120_000 });
  await expect(
    conversation.getByText("The issue is ready. Confirm it on the card"),
  ).toBeVisible({ timeout: 60_000 });
  await expect(
    conversation.getByText(ISSUE_TITLE, { exact: true }),
  ).toBeVisible();
  await expect(
    conversation.getByText("Engineering", { exact: true }),
  ).toBeVisible();
  // Everything that will be written can be read before confirming
  await conversation.getByRole("button", { name: "More" }).click();
  const description = conversation.getByText(/^Two customers can't sign in/);
  await expectNotCutOff(description);
  await capturePlaywrightCheckpoint(page, testInfo, "chat-change-pending");
  await page.setViewportSize({ width: 390, height: 844 });
  await expectNotCutOff(description);
  await capturePlaywrightCheckpoint(page, testInfo, "chat-change-phone");
  await page.setViewportSize({ width: 1280, height: 720 });
  expect(await getIssuesWithTitle()).toHaveLength(0);

  await conversation.getByRole("button", { name: "Confirm" }).click();
  const issueLink = conversation.getByRole("link", { name: "Open in Linear" });
  await expect(issueLink).toHaveAttribute(
    "href",
    /^https:\/\/linear\.app\/acme\/issue\/ENG-\d+$/,
    { timeout: 60_000 },
  );
  await expect(conversation.getByText("Done", { exact: true })).toBeVisible();
  expect(await getIssuesWithTitle()).toEqual([
    expect.objectContaining({ team: "Engineering" }),
  ]);

  await page.reload();
  await expect(issueLink).toBeVisible({ timeout: 60_000 });
  await expect(
    conversation.getByRole("button", { name: "Confirm" }),
  ).toHaveCount(0);
  await capturePlaywrightCheckpoint(page, testInfo, "chat-change-done");
});

async function expectNotCutOff(text: Locator) {
  await expect
    .poll(() =>
      text.evaluate((element) => element.scrollHeight - element.clientHeight),
    )
    .toBe(0);
}

async function getIssuesWithTitle() {
  const issues = await getLinearIssues();
  return issues.filter(({ title }) => title === ISSUE_TITLE);
}
