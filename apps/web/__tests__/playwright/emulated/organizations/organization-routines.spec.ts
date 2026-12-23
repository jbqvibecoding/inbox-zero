import { expect, type Page } from "@playwright/test";
import { test } from "../playwright-test";
import { getEmailAccountId } from "../account-test-helpers";
import {
  cleanupRoutinesFixture,
  expectVisibleAfterTransientFetch,
  markAutomationOnboardingViewed,
  prepareRoutinesFixture,
  type RoutinesFixture,
} from "../automation/automation-tabs-test-helpers";
import {
  cleanupSeededChannel,
  seedChannel,
} from "../channels/channels-test-helpers";
import { capturePlaywrightCheckpoint } from "../playwright-evidence";
import {
  cleanupOrganization,
  getMemberRoutines,
  ORGANIZATION_ID,
  seedOrganization,
} from "./organization-test-helpers";

const SERVER_ACTION_TIMEOUT_MS = 120_000;
const BROWSER_TIMEZONE = "America/New_York";
const RULE_NAME = "Playwright outage alerts";

test.use({ timezoneId: BROWSER_TIMEZONE });

let fixture: RoutinesFixture | undefined;

test.beforeEach(async ({ page }) => {
  fixture = undefined;
  fixture = await prepareRoutinesFixture(await getEmailAccountId(page));
  await seedOrganization(fixture.emailAccountId);
  await markAutomationOnboardingViewed(page);
});

test.afterEach(async () => {
  await cleanupSeededChannel();
  await cleanupOrganization();
  if (fixture) await cleanupRoutinesFixture(fixture);
});

test("an admin gives every member a routine and each member decides whether to keep it on", async ({
  page,
}, testInfo) => {
  test.setTimeout(480_000);
  if (!fixture) throw new Error("Missing test setup");
  const { emailAccountId } = fixture;

  await openOrganizationRoutines(page);
  await expect(
    page.getByRole("heading", { name: "Start with a routine" }),
  ).toBeVisible();
  await capturePlaywrightCheckpoint(
    page,
    testInfo,
    "organization-routines-templates",
  );

  await page.getByRole("button", { name: "Use Morning briefing" }).click();
  const createDialog = page.getByRole("dialog", {
    name: "New organization routine",
  });
  await expect(
    createDialog.getByText("Runs at this time in each member's own timezone."),
  ).toBeVisible();
  await createDialog.getByRole("switch", { name: "Send to chat apps" }).click();
  await capturePlaywrightCheckpoint(
    page,
    testInfo,
    "organization-routines-editor",
  );
  await createDialog.getByRole("button", { name: "Create routine" }).click();
  await expect(
    page.getByText("Routine created for all members", { exact: true }),
  ).toBeVisible({ timeout: SERVER_ACTION_TIMEOUT_MS });

  const row = getRoutineRow(page, "Morning briefing");
  await expect(row).toContainText("Weekdays at 8:00 AM · Email and chat apps");
  await expect(row).toContainText("On for 2 of 2 members");
  await capturePlaywrightCheckpoint(page, testInfo, "organization-routines");

  await openMemberRoutines(page, emailAccountId);
  // Opening the app fills in the member's timezone, which moves the routine.
  await expect
    .poll(() => getMemberRoutines(emailAccountId), { timeout: 60_000 })
    .toEqual([
      {
        member: "me",
        enabled: true,
        nextRun: "08:00",
        timezone: BROWSER_TIMEZONE,
      },
      {
        member: "teammate",
        enabled: true,
        nextRun: "08:00",
        timezone: "Asia/Tokyo",
      },
    ]);
  await expect(row).toContainText("Organization");
  await expect(row).toContainText(/Weekdays at 8:00 AM E[SD]T/);
  await openRoutineMenu(page, "Morning briefing");
  await expect(page.getByRole("menuitem")).toHaveText(["View", "Run now"]);
  await capturePlaywrightCheckpoint(
    page,
    testInfo,
    "organization-routine-member-list",
  );
  await page.getByRole("menuitem", { name: "View" }).click();
  const viewDialog = page.getByRole("dialog", { name: "Morning briefing" });
  await expect(viewDialog).toContainText(
    "Your organization manages this routine.",
  );
  await capturePlaywrightCheckpoint(
    page,
    testInfo,
    "organization-routine-member-view",
  );
  await viewDialog.getByRole("button", { name: "Close" }).click();

  const memberSwitch = page.getByRole("switch", {
    name: "Morning briefing on",
  });
  await memberSwitch.click();
  await expect(memberSwitch).not.toBeChecked({
    timeout: SERVER_ACTION_TIMEOUT_MS,
  });

  await openOrganizationRoutines(page);
  await expect(row).toContainText("On for 1 of 2 members");
  await openRoutineMenu(page, "Morning briefing");
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const editDialog = page.getByRole("dialog", {
    name: "Edit organization routine",
  });
  await editDialog.getByLabel("Time", { exact: true }).fill("09:30");
  await editDialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByText("Routine saved for all members", { exact: true }),
  ).toBeVisible({ timeout: SERVER_ACTION_TIMEOUT_MS });
  await expect(row).toContainText("Weekdays at 9:30 AM");
  expect(await getMemberRoutines(emailAccountId)).toMatchObject([
    { member: "me", enabled: false, nextRun: "09:30" },
    { member: "teammate", enabled: true, nextRun: "09:30" },
  ]);

  await page.getByRole("switch", { name: "Morning briefing on" }).click();
  await expect(row).toContainText("Off for everyone", {
    timeout: SERVER_ACTION_TIMEOUT_MS,
  });
  await openMemberRoutines(page, emailAccountId);
  await expect(memberSwitch).toBeDisabled();

  await openOrganizationRoutines(page);
  await openRoutineMenu(page, "Morning briefing");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByText("Routine deleted", { exact: true })).toBeVisible({
    timeout: SERVER_ACTION_TIMEOUT_MS,
  });
  expect(await getMemberRoutines(emailAccountId)).toEqual([]);
});

test("an organization rule notifies the chat apps each member has connected", async ({
  page,
}, testInfo) => {
  test.setTimeout(360_000);
  if (!fixture) throw new Error("Missing test setup");
  const { emailAccountId } = fixture;
  await seedChannel(emailAccountId);

  await page.goto(`/organization/${ORGANIZATION_ID}/rules`);
  await expectVisibleAfterTransientFetch(
    page,
    page.getByRole("heading", { name: "Organization rules" }),
  );
  await page.getByRole("button", { name: "Create your first rule" }).click();
  const dialog = page.getByRole("dialog", { name: "New organization rule" });
  await dialog.getByLabel("Name", { exact: true }).fill(RULE_NAME);
  await dialog
    .getByPlaceholder(/^e\.g\. Newsletters/)
    .fill("Emails that report an outage");
  await dialog.getByRole("combobox").last().click();
  await page.getByRole("option", { name: "Notify in chat apps" }).click();
  await expect(
    dialog.getByText("Sent to the chat apps each member has connected."),
  ).toBeVisible();
  await capturePlaywrightCheckpoint(
    page,
    testInfo,
    "organization-rule-notify-editor",
  );
  await dialog.getByRole("button", { name: "Create rule" }).click();
  await expect(page.getByRole("row", { name: RULE_NAME })).toContainText(
    "Notify in chat apps",
    { timeout: SERVER_ACTION_TIMEOUT_MS },
  );

  await page.goto(`/${emailAccountId}/channels`);
  const ruleToggle = page
    .locator('[data-slot="item"]', { hasText: RULE_NAME })
    .getByRole("switch");
  await expect(ruleToggle).toBeVisible({ timeout: 60_000 });
  await expect(ruleToggle).toBeChecked();
  await expect(ruleToggle).toBeDisabled();
  await capturePlaywrightCheckpoint(
    page,
    testInfo,
    "organization-rule-on-channels",
  );
});

test.describe("on phones", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("keeps organization routines inside the phone viewport", async ({
    page,
  }, testInfo) => {
    test.setTimeout(240_000);

    await openOrganizationRoutines(page);
    await page.getByRole("button", { name: "Use Morning briefing" }).click();
    const dialog = page.getByRole("dialog", {
      name: "New organization routine",
    });
    await capturePlaywrightCheckpoint(
      page,
      testInfo,
      "organization-routines-editor-phone",
    );
    await expectNoHorizontalScroll(page);
    await dialog.getByRole("button", { name: "Create routine" }).click();
    const row = getRoutineRow(page, "Morning briefing");
    await expect(row).toContainText("On for 2 of 2 members", {
      timeout: SERVER_ACTION_TIMEOUT_MS,
    });
    await expect(
      row.getByRole("button", { name: "Morning briefing options" }),
    ).toBeInViewport();
    await expectNoHorizontalScroll(page);
    await capturePlaywrightCheckpoint(
      page,
      testInfo,
      "organization-routines-phone",
    );
  });
});

async function openOrganizationRoutines(page: Page) {
  await page.goto(`/organization/${ORGANIZATION_ID}/routines`);
  await expectVisibleAfterTransientFetch(
    page,
    page.getByRole("heading", { name: "Organization routines" }),
  );
}

async function openMemberRoutines(page: Page, emailAccountId: string) {
  await page.goto(`/${emailAccountId}/automation?tab=routines`);
  await expectVisibleAfterTransientFetch(
    page,
    getRoutineRow(page, "Morning briefing"),
  );
}

function getRoutineRow(page: Page, name: string) {
  return page.locator('[data-slot="item"]', {
    has: page.getByRole("button", { name: `${name} options` }),
  });
}

async function openRoutineMenu(page: Page, name: string) {
  await page.getByRole("button", { name: `${name} options` }).click();
}

async function expectNoHorizontalScroll(page: Page) {
  await expect
    .poll(() =>
      page
        .locator("html")
        .evaluate((element) => element.scrollWidth - element.clientWidth),
    )
    .toBeLessThanOrEqual(1);
}
