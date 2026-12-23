import { expect } from "@playwright/test";
import escapeRegExp from "lodash/escapeRegExp";
import { test } from "../playwright-test";
import { getEmailAccount } from "../account-test-helpers";
import { capturePlaywrightCheckpoint } from "../playwright-evidence";
import { markAssistantOnboardingViewed } from "./channels-test-helpers";

test("shows the assistant address with an upgrade hint and copies it", async ({
  page,
}, testInfo) => {
  const { id: emailAccountId, email } = await getEmailAccount(page);
  const [localPart, domain] = email.split("@");
  await markAssistantOnboardingViewed(page);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  // Other specs can leave a premium record on the shared test account.
  await page.route("**/api/user/me", async (route) => {
    // Retries if the server closes the idle connection this request reuses
    const response = await route.fetch({ maxRetries: 1 });
    await route.fulfill({
      response,
      json: { ...(await response.json()), premium: null },
    });
  });

  await page.goto(`/${emailAccountId}/channels`);
  const section = page.locator("section", {
    has: page.getByRole("heading", { name: "Email", exact: true }),
  });
  const address = section.getByRole("textbox");

  // Development servers use the +ai-test suffix.
  await expect(address).toHaveValue(
    new RegExp(
      `^${escapeRegExp(localPart)}\\+ai(-test)?@${escapeRegExp(domain)}$`,
    ),
    { timeout: 60_000 },
  );
  await expect(section.getByText("Replies go only to you.")).toBeVisible();
  await expect(
    section.getByRole("button", { name: "Upgrade", exact: true }),
  ).toBeVisible();
  await capturePlaywrightCheckpoint(page, testInfo, "channels-assistant-email");

  await section.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(
    section.getByRole("button", { name: "Copied!", exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    await address.inputValue(),
  );
});
