import { expect, type Locator, type Page } from "@playwright/test";
import { ROUTINE_TEMPLATES } from "@/utils/automation-jobs/templates";
import { test } from "../playwright-test";
import { getEmailAccountId } from "../account-test-helpers";
import { resetLlmEmulator, scriptLlmReplies } from "../llm-test-helpers";
import {
  deleteProviderMessage,
  deliverWebhook,
  insertInboxMailInConversation,
  readProviderAccessToken,
  readProviderPosition,
} from "../mail/mail-test-helpers";
import { capturePlaywrightCheckpoint } from "../playwright-evidence";
import {
  cleanupRoutinesFixture,
  expectVisibleAfterTransientFetch,
  getAccountTimezone,
  getEmailRoutineRuns,
  getRoutineStates,
  LEGACY_CHECK_IN_NAME,
  markAutomationOnboardingViewed,
  prepareRoutinesFixture,
  type RoutinesFixture,
  seedEmailRoutine,
  seedLegacyCheckIn,
  setSyncPosition,
} from "./automation-tabs-test-helpers";

const SERVER_ACTION_TIMEOUT_MS = 120_000;
const BROWSER_TIMEZONE = "America/New_York";
// Eastern time is EST or EDT depending on when the suite runs.
const EASTERN = "E[SD]T";
const morningBriefing = ROUTINE_TEMPLATES.find(
  (template) => template.id === "morning-briefing",
);

test.use({ timezoneId: BROWSER_TIMEZONE });

let fixture: RoutinesFixture | undefined;

test.beforeEach(async ({ page }) => {
  fixture = undefined;
  fixture = await prepareRoutinesFixture(await getEmailAccountId(page));
  await markAutomationOnboardingViewed(page);
});

test.afterEach(async () => {
  if (fixture) await cleanupRoutinesFixture(fixture);
});

test("creates, edits, turns off, and deletes a routine from a template", async ({
  page,
}, testInfo) => {
  if (!fixture || !morningBriefing) throw new Error("Missing test setup");
  const { emailAccountId } = fixture;

  await openRoutinesTab(page, emailAccountId);
  await expectVisibleAfterTransientFetch(
    page,
    page.getByRole("heading", { name: "Start with a routine" }),
  );
  await capturePlaywrightCheckpoint(page, testInfo, "routines-templates");

  await page.getByRole("button", { name: "Use Morning briefing" }).click();
  const createDialog = page.getByRole("dialog", { name: "New routine" });
  await expect(createDialog.getByLabel("Name", { exact: true })).toHaveValue(
    "Morning briefing",
  );
  await expect(
    createDialog.getByLabel("Instructions", { exact: true }),
  ).toHaveValue(morningBriefing.prompt);
  for (const day of ["Mon", "Tue", "Wed", "Thu", "Fri"]) {
    await expect(getDayChip(createDialog, day)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  }
  await expect(getDayChip(createDialog, "Sat")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(createDialog.getByLabel("Time", { exact: true })).toHaveValue(
    "08:00",
  );
  await expect(
    createDialog.getByText(`Times are in your timezone, ${BROWSER_TIMEZONE}.`),
  ).toBeVisible();
  await expect(
    createDialog.getByRole("switch", { name: "Send by email" }),
  ).toBeChecked();
  await capturePlaywrightCheckpoint(page, testInfo, "routines-editor");

  await createDialog.getByRole("button", { name: "Create routine" }).click();
  await expect(page.getByText("Routine created", { exact: true })).toBeVisible({
    timeout: SERVER_ACTION_TIMEOUT_MS,
  });
  const createdRow = getRoutineRow(page, "Morning briefing");
  await expect(createdRow).toContainText(
    new RegExp(`Weekdays at 8:00 AM ${EASTERN} · Email`),
  );
  await expect(createdRow).toContainText(/Next \w{3}, \w{3} \d+ at 8:00 AM/);
  await expect
    .poll(() => getRoutineStates(emailAccountId))
    .toMatchObject([
      {
        name: "Morning briefing",
        enabled: true,
        prompt: morningBriefing.prompt,
        cronExpression: "0 8 * * 1-5",
        timezone: null,
        sendEmail: true,
        sendToChat: false,
        hasNextRun: true,
      },
    ]);
  await capturePlaywrightCheckpoint(page, testInfo, "routines-list");

  await openRoutineMenu(page, "Morning briefing");
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const editDialog = page.getByRole("dialog", { name: "Edit routine" });
  await editDialog.getByLabel("Name", { exact: true }).fill("Daily briefing");
  await getDayChip(editDialog, "Sat").click();
  await editDialog.getByLabel("Time", { exact: true }).fill("07:30");
  // Results are always saved to the routine's chat, so email is optional.
  await editDialog.getByRole("switch", { name: "Send by email" }).click();
  await editDialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Routine saved", { exact: true })).toBeVisible({
    timeout: SERVER_ACTION_TIMEOUT_MS,
  });
  await expect(getRoutineRow(page, "Daily briefing")).toContainText(
    new RegExp(
      `Mon, Tue, Wed, Thu, Fri and Sat at 7:30 AM ${EASTERN} · Saved to its chat only`,
    ),
  );
  await expect
    .poll(() => getRoutineStates(emailAccountId))
    .toMatchObject([
      {
        name: "Daily briefing",
        cronExpression: "30 7 * * 1-6",
        timezone: null,
        sendEmail: false,
        sendToChat: false,
      },
    ]);

  const routineSwitch = page.getByRole("switch", { name: "Daily briefing on" });
  await routineSwitch.click();
  await expect(routineSwitch).not.toBeChecked();
  await expect
    .poll(() => getRoutineStates(emailAccountId), {
      timeout: SERVER_ACTION_TIMEOUT_MS,
    })
    .toMatchObject([{ enabled: false }]);
  await expect(getRoutineRow(page, "Daily briefing")).toContainText("Off");

  await openRoutineMenu(page, "Daily briefing");
  await expect(page.getByRole("menuitem", { name: "Run now" })).toBeDisabled();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByText("Routine deleted", { exact: true })).toBeVisible({
    timeout: SERVER_ACTION_TIMEOUT_MS,
  });
  await expect(
    page.getByRole("heading", { name: "Start with a routine" }),
  ).toBeVisible();
  await expect.poll(() => getRoutineStates(emailAccountId)).toEqual([]);
});

test("moves a check-in set up in UTC to the account timezone when its time changes", async ({
  page,
}, testInfo) => {
  if (!fixture) throw new Error("Missing test setup");
  const { emailAccountId } = fixture;
  await seedLegacyCheckIn(emailAccountId);

  await openRoutinesTab(page, emailAccountId);
  const row = getRoutineRow(page, LEGACY_CHECK_IN_NAME);
  await expectVisibleAfterTransientFetch(page, row);
  await expect(row).toContainText(
    "Weekdays at 9:00 AM and 2:00 PM UTC · Saved to its chat only (no chat app has Routines on)",
  );
  await expect(row).toContainText(
    `Set up in UTC. Edit the time to use ${BROWSER_TIMEZONE}.`,
  );
  await capturePlaywrightCheckpoint(page, testInfo, "routines-legacy-check-in");

  await openRoutineMenu(page, LEGACY_CHECK_IN_NAME);
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit routine" });
  await expect(
    dialog.getByText("Weekdays at 9:00 AM and 2:00 PM UTC", { exact: true }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Change", exact: true }).click();
  await expect(getDayChip(dialog, "Mon")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(dialog.getByLabel("Time", { exact: true })).toHaveValue("08:00");
  await expect(
    dialog.getByText(
      `Runs on UTC time. A new day or time moves it to your timezone, ${BROWSER_TIMEZONE}.`,
    ),
  ).toBeVisible();
  await dialog.getByRole("switch", { name: "Send by email" }).click();
  await capturePlaywrightCheckpoint(page, testInfo, "routines-legacy-editor");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();

  await expect(page.getByText("Routine saved", { exact: true })).toBeVisible({
    timeout: SERVER_ACTION_TIMEOUT_MS,
  });
  await expect(row).toContainText(
    new RegExp(
      `Weekdays at 8:00 AM ${EASTERN} · Email \\(no chat app has Routines on\\)`,
    ),
  );
  await expect(row).not.toContainText("Set up in UTC");
  await expect
    .poll(() => getRoutineStates(emailAccountId))
    .toMatchObject([
      {
        name: LEGACY_CHECK_IN_NAME,
        enabled: true,
        prompt: null,
        cronExpression: "0 8 * * 1-5",
        timezone: null,
        sendEmail: true,
        sendToChat: true,
        hasNextRun: true,
      },
    ]);
});

test("starts a routine on matching emails, until it's switched to a schedule", async ({
  page,
}, testInfo) => {
  if (!fixture) throw new Error("Missing test setup");
  const { emailAccountId } = fixture;

  await openRoutinesTab(page, emailAccountId);
  await page
    .getByRole("button", { name: "Use Customer recap" })
    .click({ timeout: 60_000 });
  const createDialog = page.getByRole("dialog", { name: "New routine" });
  await expect(
    createDialog.getByRole("radio", { name: "When an email arrives" }),
  ).toBeChecked();
  await expect(getDayChip(createDialog, "Mon")).toHaveCount(0);
  const from = createDialog.getByLabel("From", { exact: true });
  const onlyIf = createDialog.getByLabel("Only if", { exact: true });
  await expect(onlyIf).toHaveValue("It's from a customer or client");
  await capturePlaywrightCheckpoint(page, testInfo, "routines-email-editor");

  const createButton = createDialog.getByRole("button", {
    name: "Create routine",
  });
  const missingCondition = createDialog.getByText(
    "Fill in at least one, so the routine doesn't run on every email.",
  );
  await onlyIf.fill("");
  await createButton.click();
  await expect(missingCondition).toBeVisible();
  await capturePlaywrightCheckpoint(page, testInfo, "routines-email-error");
  await onlyIf.fill("It's from a customer");
  await expect(missingCondition).toHaveCount(0);
  await from.fill("Dana, @acme.com");
  await createButton.click();
  await expect(
    createDialog.getByText(
      "Use addresses or domains, such as jane@example.com, @acme.com.",
    ),
  ).toBeVisible();
  await from.fill("dana@acme.com, @acme.io");
  await createButton.click();
  await expect(page.getByText("Routine created", { exact: true })).toBeVisible({
    timeout: SERVER_ACTION_TIMEOUT_MS,
  });

  const row = getRoutineRow(page, "Customer recap");
  await expect(row).toContainText(
    "When an email arrives from dana@acme.com, @acme.io that meets “It's from a customer” · Email",
  );
  await expect(row).toContainText("Hasn't run yet");
  await expect
    .poll(() => getRoutineStates(emailAccountId))
    .toMatchObject([
      {
        name: "Customer recap",
        cronExpression: null,
        hasNextRun: false,
        emailFrom: "dana@acme.com, @acme.io",
        emailSubject: null,
        emailCondition: "It's from a customer",
      },
    ]);
  await capturePlaywrightCheckpoint(page, testInfo, "routines-email-list");

  await openRoutineMenu(page, "Customer recap");
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const editDialog = page.getByRole("dialog", { name: "Edit routine" });
  await expect(editDialog.getByLabel("From", { exact: true })).toHaveValue(
    "dana@acme.com, @acme.io",
  );
  await editDialog.getByRole("radio", { name: "On a schedule" }).click();
  await expect(getDayChip(editDialog, "Mon")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await editDialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Routine saved", { exact: true })).toBeVisible({
    timeout: SERVER_ACTION_TIMEOUT_MS,
  });
  await expect(row).toContainText(
    new RegExp(`Weekdays at 8:00 AM ${EASTERN} · Email`),
  );
  await expect
    .poll(() => getRoutineStates(emailAccountId))
    .toMatchObject([
      {
        cronExpression: "0 8 * * 1-5",
        hasNextRun: true,
        emailFrom: null,
        emailCondition: null,
      },
    ]);
});

test("reports on each matching email in the routine's chat", async ({
  page,
}, testInfo) => {
  if (!fixture) throw new Error("Missing test setup");
  const { emailAccountId } = fixture;
  const routineName = "Customer recap";
  const runPrompt = `Run the "${routineName}" routine`;
  await seedEmailRoutine(emailAccountId, {
    name: routineName,
    emailCondition: "It's from a customer",
  });
  await resetLlmEmulator();
  await scriptLlmReplies([
    { match: "<routine_conditions>", object: { matches: [1] } },
    {
      match: runPrompt,
      toolCall: {
        name: "finalizeRoutine",
        arguments: {
          headline: "Dana Lee at Acme wants to renew with 10 more seats.",
          items: [
            { text: "They need a quote before Friday." },
            { text: "You still owe them the updated contract." },
          ],
        },
      },
    },
  ]);

  const token = await readProviderAccessToken();
  await setSyncPosition(
    emailAccountId,
    await readProviderPosition(page, token),
  );
  const receivedMessageIds: string[] = [];
  const receiveEmail = async (subject: string, bodyText: string) => {
    const messageId = await insertInboxMailInConversation(page, {
      threadId: `playwright-customer-${testInfo.testId}-${testInfo.retry}`,
      messageId: "",
      subject,
      from: "Dana Lee <dana@acme.com>",
      bodyText,
    });
    receivedMessageIds.push(messageId);
    await deliverWebhook(page, { token, messageId });
    await expect
      .poll(getEmailRoutineRuns, { timeout: SERVER_ACTION_TIMEOUT_MS })
      .toEqual(
        receivedMessageIds.map((id) => ({ messageId: id, status: "SENT" })),
      );
  };

  try {
    await receiveEmail(
      "Contract renewal",
      "We'd like to renew with 10 more seats. Can you send a quote before Friday?",
    );
    await scriptLlmReplies([
      {
        match: runPrompt,
        toolCall: {
          name: "finalizeRoutine",
          arguments: {
            headline: "Dana Lee accepted the renewal quote.",
            items: [],
          },
        },
      },
    ]);
    await receiveEmail("Re: Contract renewal", "The quote works for us.");

    await openRoutinesTab(page, emailAccountId);
    const row = getRoutineRow(page, routineName);
    await expect(row).toContainText(/Last ran less than a minute ago/, {
      timeout: 60_000,
    });
    await row
      .getByRole("link", { name: `Open chat for ${routineName}` })
      .click();

    // Both emails are in one thread, but each result names its own.
    const conversation = page.getByRole("log");
    await expect(
      conversation.getByText("Contract renewal", { exact: true }),
    ).toBeVisible({ timeout: 60_000 });
    await expect(
      conversation.getByText("Re: Contract renewal", { exact: true }),
    ).toBeVisible();
    await expect(
      conversation.getByText("Dana Lee", { exact: true }),
    ).toHaveCount(2);
    await expect(
      conversation.getByText("You still owe them the updated contract."),
    ).toBeVisible();
    await expect(
      conversation.getByText("Dana Lee accepted the renewal quote."),
    ).toBeVisible();
    await capturePlaywrightCheckpoint(page, testInfo, "routines-email-chat");

    await conversation
      .getByText("Re: Contract renewal", { exact: true })
      .click();
    await expect(conversation.getByText("The quote works for us.")).toBeVisible(
      { timeout: 60_000 },
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await capturePlaywrightCheckpoint(
      page,
      testInfo,
      "routines-email-chat-phone",
    );
  } finally {
    for (const messageId of receivedMessageIds) {
      await deleteProviderMessage(page, messageId);
    }
  }
});

async function openRoutinesTab(page: Page, emailAccountId: string) {
  await page.goto(`/${emailAccountId}/automation?tab=routines`);
  await expect(page.getByRole("button", { name: /^Routines/ })).toHaveAttribute(
    "data-selected",
    "true",
  );
  // The tab fills in the account timezone from the browser.
  await expect
    .poll(() => getAccountTimezone(emailAccountId), { timeout: 60_000 })
    .toBe(BROWSER_TIMEZONE);
}

function getRoutineRow(page: Page, name: string) {
  return page.locator('[data-slot="item"]', {
    has: page.getByRole("button", { name: `${name} options` }),
  });
}

async function openRoutineMenu(page: Page, name: string) {
  await page.getByRole("button", { name: `${name} options` }).click();
}

function getDayChip(dialog: Locator, day: string) {
  return dialog.getByRole("button", { name: day, exact: true });
}
