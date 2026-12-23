import { expect, type Locator, type Page } from "@playwright/test";
import { ROUTINE_TEMPLATES } from "@/utils/automation-jobs/templates";
import { test } from "../playwright-test";
import { getEmailAccountId } from "../account-test-helpers";
import { capturePlaywrightCheckpoint } from "../playwright-evidence";
import {
  cleanupRoutinesFixture,
  expectVisibleAfterTransientFetch,
  getAccountTimezone,
  getRoutineStates,
  LEGACY_CHECK_IN_NAME,
  markAutomationOnboardingViewed,
  prepareRoutinesFixture,
  type RoutinesFixture,
  seedLegacyCheckIn,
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
    .toEqual([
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
    .toEqual([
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
