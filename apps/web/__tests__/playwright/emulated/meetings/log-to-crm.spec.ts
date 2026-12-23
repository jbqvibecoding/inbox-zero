import { expect } from "@playwright/test";
import { test } from "../playwright-test";
import { deleteAllChats } from "../chat/chat-test-helpers";
import {
  getLlmRequests,
  resetLlmEmulator,
  scriptLlmReplies,
} from "../llm-test-helpers";
import { connectMcpApp, disconnectMcpApp } from "../mcp-app-test-helpers";
import { capturePlaywrightCheckpoint } from "../playwright-evidence";
import {
  cleanUpMeetingBotFixture,
  type MeetingBotFixture,
  openMeetings,
  prepareMeetingBotFixture,
} from "./meeting-bot-test-helpers";

const CRM_MESSAGE =
  "Add a note about this meeting to the right company or person in Attio.";

let fixture: MeetingBotFixture | undefined;

test.beforeEach(async ({ page }) => {
  fixture = undefined;
  fixture = await prepareMeetingBotFixture(page, { isEnabled: true });
});

test.afterEach(async () => {
  await resetLlmEmulator();
  if (!fixture) return;
  await disconnectMcpApp(fixture.emailAccountId, "attio");
  await deleteAllChats(fixture.emailAccountId);
  await cleanUpMeetingBotFixture(fixture);
});

test("has the chat prepare a note about the meeting in Attio", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  if (!fixture) throw new Error("The Meeting Bot fixture was not prepared");
  await scriptLlmReplies([
    {
      match: CRM_MESSAGE,
      toolCall: {
        name: "askIntegrations",
        arguments: { request: "Add a note to Acme about the product review." },
      },
    },
    {
      match: "You carry out one request in the apps",
      toolCall: {
        name: "create-note",
        arguments: {
          parent_object: "companies",
          parent_record_id: "record-acme",
          title: "Product review",
          content: "They ship the onboarding improvements on Friday.",
        },
      },
    },
    { match: "Nothing was written yet.", text: "A note is ready to confirm." },
    {
      match: "ready to confirm on the card",
      text: "The note for Acme is ready to confirm.",
    },
  ]);

  await openMeetings(page, fixture);
  const openMeeting = () =>
    page
      .getByRole("button", { name: "Recorded product review" })
      .click({ timeout: 60_000 });
  const meetingDialog = page.getByRole("dialog", {
    name: "Recorded product review",
  });
  const logToCrm = meetingDialog.getByRole("button", { name: "Log to CRM" });
  await openMeeting();
  await expect(
    meetingDialog.getByRole("button", { name: "Create tasks" }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(logToCrm).toHaveCount(0);

  await connectMcpApp(fixture.emailAccountId, "attio");
  await page.reload();
  await openMeeting();
  await expect(logToCrm).toBeVisible({ timeout: 60_000 });
  await capturePlaywrightCheckpoint(page, testInfo, "log-to-crm-button");
  await logToCrm.click();

  await expect(meetingDialog).toHaveCount(0);
  const conversation = page.getByRole("log");
  await expect(conversation.getByText(CRM_MESSAGE)).toBeVisible();
  await expect(
    conversation.getByRole("heading", { name: "Create note in Attio" }),
  ).toBeVisible({ timeout: 120_000 });
  await expect(
    conversation.getByText("The note for Acme is ready to confirm."),
  ).toBeVisible({ timeout: 60_000 });
  await capturePlaywrightCheckpoint(page, testInfo, "log-to-crm-card");

  // Other specs and background tasks send the model requests too
  const prompts = (await getLlmRequests()).map(({ messages }) =>
    messages.map(({ content }) => content).join("\n"),
  );
  const prompt = prompts.find((text) => text.includes(CRM_MESSAGE));
  expect(prompt).toContain("Title: Recorded product review");
  expect(prompt).toContain(
    "- Prepare the customer announcement. (owner: Jordan)",
  );

  await conversation.getByRole("button", { name: "Confirm" }).click();
  await expect(conversation.getByText("Done", { exact: true })).toBeVisible({
    timeout: 60_000,
  });

  // On a phone, the chat covers the page
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await openMeeting();
  await logToCrm.click();
  await expect(
    conversation.getByRole("button", { name: "Confirm" }),
  ).toBeVisible({ timeout: 120_000 });
  await capturePlaywrightCheckpoint(page, testInfo, "log-to-crm-phone");
});
