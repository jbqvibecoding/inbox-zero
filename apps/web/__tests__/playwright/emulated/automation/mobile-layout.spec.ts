import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "../playwright-test";
import { getEmailAccountId } from "../account-test-helpers";
import { capturePlaywrightCheckpoint } from "../playwright-evidence";
import {
  getAutomationSettingsCard,
  markAutomationOnboardingViewed,
} from "./automation-tabs-test-helpers";

const subject = "Project receipt with a long subject and reference number";
const message = {
  id: "mobile-message",
  threadId: "mobile-thread",
  headers: {
    from: "Demo Notifications <notifications@example.com>",
    to: "demo@example.com",
    subject,
    date: "2026-01-01T09:00:00.000Z",
  },
  date: "2026-01-01T09:00:00.000Z",
  historyId: "1",
  inline: [],
  snippet: "A routine project receipt for the demo workspace.",
  labelIds: ["INBOX"],
};

test.use({ viewport: { width: 390, height: 844 }, timezoneId: "UTC" });

// A stubbed request can still be in flight when a test ends; its route.fetch
// then fails and the error is charged to the next test.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("keeps Test row controls inside the phone viewport", async ({
  page,
}, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  await markAutomationOnboardingViewed(page);
  await page.route(/\/api\/messages(?:\?|$)/, (route) =>
    route.fulfill({ json: { messages: [message] } }),
  );
  await page.goto(`/${emailAccountId}/automation?tab=test`);
  const row = page.getByRole("row").filter({ hasText: subject });
  await expect(row).toBeVisible();
  await expectNoHorizontalOverflow(row.locator("xpath=ancestor::table/.."));
  await expectInViewportAfterScrolling(row, [
    row.getByRole("button", { name: "Test", exact: true }),
  ]);
  await capturePlaywrightCheckpoint(page, testInfo, "mobile-test");
});

for (const ruleName of [
  "Project receipt notifications and updates",
  "ProjectReceiptNotificationsAndUpdates".repeat(8),
]) {
  test(`keeps History actions readable on phones for ${ruleName.includes(" ") ? "spaced" : "unbroken"} rule names`, async ({
    page,
  }, testInfo) => {
    const emailAccountId = await getEmailAccountId(page);
    await markAutomationOnboardingViewed(page);
    await page.route("**/api/user/executed-rules/history?**", (route) =>
      route.fulfill({
        json: {
          totalPages: 1,
          results: [
            {
              messageId: message.id,
              threadId: message.threadId,
              messageCount: 1,
              executedRules: [
                {
                  id: "mobile-execution",
                  createdAt: "2026-01-01T09:00:00.000Z",
                  status: "APPLIED",
                  automated: true,
                  reason: "Routine receipt",
                  rule: {
                    id: "mobile-rule",
                    name: ruleName,
                  },
                  actions: [],
                },
              ],
            },
          ],
        },
      }),
    );
    await page.route("**/api/messages/batch?**", (route) =>
      route.fulfill({ json: { messages: [message] } }),
    );
    await page.goto(`/${emailAccountId}/automation?tab=history`);
    const row = page.getByRole("row").filter({ hasText: subject });
    await expect(row).toBeVisible();
    await expectNoHorizontalOverflow(row.locator("xpath=ancestor::table/.."));
    await expectInViewportAfterScrolling(row, [
      row.getByText(ruleName, { exact: true }),
      row.getByRole("button", { name: "Fix", exact: true }),
    ]);
    await capturePlaywrightCheckpoint(page, testInfo, "mobile-history");
  });
}

test("keeps the tab bar and Approvals decisions inside the phone viewport", async ({
  page,
}, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  await markAutomationOnboardingViewed(page);
  await page.route(/\/api\/user\/approvals(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        total: 12,
        approvals: [
          {
            id: "mobile-approval",
            type: "FORWARD",
            createdAt: "2026-01-01T09:00:00.000Z",
            to: "project-accounting-team@example.com",
            cc: null,
            bcc: null,
            subject: null,
            content: null,
            url: null,
            integrationName: null,
            integrationToolName: null,
            executedRule: {
              messageId: message.id,
              threadId: message.threadId,
              rule: { id: "mobile-rule", name: "Forward project receipts" },
            },
          },
        ],
      },
    }),
  );
  await page.route("**/api/messages/batch?**", (route) =>
    route.fulfill({ json: { messages: [message] } }),
  );
  await page.goto(`/${emailAccountId}/automation?tab=approvals`);
  const row = page.getByRole("row").filter({ hasText: subject });
  await expect(row).toBeVisible();
  await expectNoHorizontalOverflow(row.locator("xpath=ancestor::table/.."));
  await expectInViewportAfterScrolling(row, [
    row.getByRole("button", { name: "Approve", exact: true }),
    row.getByRole("button", { name: "Reject", exact: true }),
  ]);
  await capturePlaywrightCheckpoint(page, testInfo, "mobile-approvals");
});

test("aligns the signature editor and preview at phone width", async ({
  page,
}, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  await markAutomationOnboardingViewed(page);
  await page.goto(`/${emailAccountId}/automation?tab=settings`);
  await getAutomationSettingsCard(page, "Email signature")
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Email signature",
    exact: true,
  });
  const editor = dialog.locator("#signature");
  const preview = dialog.locator('iframe[title="Signature Preview"]');
  await editor.fill("<p>Demo Support Team</p>");
  await capturePlaywrightCheckpoint(page, testInfo, "mobile-signature");
  const editorBox = await editor.boundingBox();
  const previewBox = await preview.boundingBox();
  expect(editorBox!.width).toBeGreaterThan(300);
  expect(previewBox!.y).toBeGreaterThanOrEqual(
    editorBox!.y + editorBox!.height,
  );
  await expectNoHorizontalOverflow(dialog);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeHidden();
});

test("keeps learned patterns closable and the add form usable on phones", async ({
  page,
}, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  await markAutomationOnboardingViewed(page);
  await page.route("**/api/user/group", (route) =>
    route.fulfill({
      json: {
        groups: [
          {
            id: "mobile-patterns",
            name: "Demo receipts",
            rule: { id: "mobile-rule", name: "Project receipts" },
            _count: { items: 30 },
          },
        ],
      },
    }),
  );
  await page.route("**/api/user/group/mobile-patterns/items", (route) =>
    route.fulfill({
      json: {
        group: {
          name: "Demo receipts",
          items: Array.from({ length: 30 }, (_, index) => ({
            id: `mobile-pattern-${index}`,
            type: "FROM",
            value: `receipt-${index}@demo-project.example.com`,
            exclude: false,
            createdAt: "2026-01-01T09:00:00.000Z",
            updatedAt: "2026-01-01T09:00:00.000Z",
          })),
        },
      },
    }),
  );
  await page.goto(`/${emailAccountId}/automation?tab=settings`);
  await getAutomationSettingsCard(page, "Learned patterns")
    .getByRole("button", { name: "View", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Learned patterns",
    exact: true,
  });
  await dialog
    .getByRole("button", { name: "Add pattern", exact: true })
    .click();
  const input = dialog.getByPlaceholder("e.g. hello@company.com");
  await input.fill("receipts@example.com");
  await capturePlaywrightCheckpoint(page, testInfo, "mobile-patterns-add");
  expect((await input.boundingBox())!.width).toBeGreaterThan(180);
  await expectInViewport(
    dialog.getByRole("button", { name: "Close", exact: true }),
  );
  await expectNoHorizontalOverflow(dialog);
  await dialog.locator("div.overflow-y-auto").evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expectInViewport(
    dialog.getByRole("button", { name: "Close", exact: true }),
  );
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toBeHidden();
});

test("keeps calendar options and availability controls on phones", async ({
  page,
}, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  await markAutomationOnboardingViewed(page);
  await page.route("**/api/user/calendars", (route) =>
    route.fulfill({
      json: {
        timezone: "UTC",
        connections: [
          {
            id: "mobile-calendar",
            provider: "google",
            email: "calendar-notifications@demo-project.example.com",
            isConnected: true,
            calendars: [
              {
                id: "mobile-primary",
                name: "Demo team calendar",
                calendarId: "primary",
                isEnabled: true,
                primary: true,
                timezone: "UTC",
              },
            ],
          },
        ],
      },
    }),
  );
  await page.goto(`/${emailAccountId}/calendars`);
  const options = page.getByRole("button", {
    name: "Calendar options",
    exact: true,
  });
  await expect(options).toBeVisible();
  await capturePlaywrightCheckpoint(page, testInfo, "mobile-calendars");
  await expectInViewport(options);
  await options.click();
  await expect(
    page.getByRole("menuitem", { name: "Disconnect", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  const availability = page
    .getByRole("heading", { name: "Availability", exact: true })
    .locator("xpath=ancestor::section");
  await expect(
    availability.locator('input[type="time"]').first(),
  ).toBeVisible();
  await availability.scrollIntoViewIfNeeded();
  await capturePlaywrightCheckpoint(page, testInfo, "mobile-availability");
  await expectNoHorizontalOverflow(availability);
});

test("keeps integration requests accessible on phones", async ({
  page,
}, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  await routeActivePremium(page);
  await markAutomationOnboardingViewed(page);
  await page.goto(`/${emailAccountId}/integrations`);
  const request = page.getByRole("button", {
    name: "Request an Integration",
    exact: true,
  });
  await expect(request).toBeVisible();
  await capturePlaywrightCheckpoint(page, testInfo, "mobile-integrations");
  await expectInViewport(request);
  await request.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true })
    .click();
});

test("keeps Routines rows readable on phones", async ({ page }, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  const routineName =
    "Weekly follow-up review for customer escalations and renewals";
  const emailRoutineName = "Customer recap";
  await routeActivePremium(page);
  await page.route("**/api/user/routines", (route) =>
    route.fulfill({
      json: {
        timezone: "UTC",
        maxRoutines: 10,
        maxEmailRunsPerDay: 20,
        routines: [
          {
            id: "mobile-routine",
            name: routineName,
            enabled: true,
            prompt: "Threads where I've waited more than a few days.",
            trigger: "schedule",
            cronExpression: "0 15 * * 5",
            timezone: "UTC",
            sendEmail: true,
            sendToChat: true,
            chatId: "mobile-routine-chat",
            nextRunAt: "2026-12-18T15:00:00.000Z",
            schedule: { days: ["fri"], time: "15:00" },
            scheduleDescription: "Fridays at 3:00 PM UTC",
            lastRun: {
              status: "SKIPPED",
              at: "2026-12-11T15:00:00.000Z",
              skipReason: "No connected chat app has Routines turned on",
            },
          },
          {
            id: "mobile-email-routine",
            name: emailRoutineName,
            enabled: true,
            prompt: null,
            trigger: "email",
            timezone: "UTC",
            emailFrom: "enterprise-procurement@acme-logistics.example",
            emailSubject: "renewal",
            emailCondition: "It asks for a decision or a signature",
            emailRunLimitEndsAt: "2026-12-25T09:12:00.000Z",
            sendEmail: true,
            sendToChat: false,
            chatId: "mobile-email-routine-chat",
            nextRunAt: null,
            schedule: null,
            scheduleDescription: null,
            lastRun: null,
          },
        ],
      },
    }),
  );
  await markAutomationOnboardingViewed(page);
  await page.goto(`/${emailAccountId}/automation?tab=routines`);
  const row = page.locator('[data-slot="item"]', { hasText: routineName });
  await expect(row).toBeVisible();
  await expectNoHorizontalOverflow(row);
  await expectInViewportAfterScrolling(row, [
    row.getByRole("link", { name: `Open chat for ${routineName}` }),
    row.getByRole("switch", { name: `${routineName} on` }),
    row.getByRole("button", { name: `${routineName} options` }),
  ]);

  const emailRow = page.locator('[data-slot="item"]', {
    hasText: emailRoutineName,
  });
  await expect(emailRow).toContainText(
    "Reached 20 runs in 24 hours. New emails are skipped until Fri, Dec 25 at 9:12 AM",
  );
  await expectNoHorizontalOverflow(emailRow);
  // What starts it takes more lines than a schedule, and none are cut off.
  for (const text of await emailRow
    .locator('[data-slot="item-description"]')
    .all()) {
    await expect
      .poll(() =>
        text.evaluate((element) => element.scrollHeight - element.clientHeight),
      )
      .toBeLessThanOrEqual(1);
  }
  await expect(page.getByRole("button", { name: "New routine" })).toBeEnabled();
  await capturePlaywrightCheckpoint(page, testInfo, "mobile-routines");

  await emailRow
    .getByRole("button", { name: `${emailRoutineName} options` })
    .click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit routine" });
  await expect(
    dialog.getByRole("radio", { name: "When an email arrives" }),
  ).toBeChecked();
  await expectNoHorizontalOverflow(dialog);
  await capturePlaywrightCheckpoint(page, testInfo, "mobile-routine-editor");
});

test("keeps the assistant address and Copy button on phones", async ({
  page,
}, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  await routeWithoutPremium(page);
  await markAutomationOnboardingViewed(page);
  await page.goto(`/${emailAccountId}/channels`);
  const section = page.locator("section", {
    has: page.getByRole("heading", { name: "Email", exact: true }),
  });
  const address = section.getByRole("textbox");
  await expect(address).toHaveValue(/\+ai/, { timeout: 60_000 });
  await expect(
    section.getByRole("button", { name: "Upgrade", exact: true }),
  ).toBeVisible();
  await expectNoHorizontalOverflow(section);
  await expectInViewportAfterScrolling(section, [
    address,
    section.getByRole("button", { name: "Copy", exact: true }),
  ]);
  await capturePlaywrightCheckpoint(page, testInfo, "mobile-assistant-email");
});

test("keeps About you memories and their actions on phones", async ({
  page,
}, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  const chatMemory =
    "When Dana from Acme Logistics asks about the quarterly renewal, remind me to loop in procurement before replying.";
  const replyMemory =
    "Quote annual pricing to enterprise-procurement@acme-logistics.example first.";
  await page.route("**/api/user/about-you", (route) =>
    route.fulfill({
      json: {
        learnedWritingStyle: null,
        learnedStylePreferenceCount: 0,
        chatMemories: [
          {
            id: "mobile-chat-memory",
            content: chatMemory,
            createdAt: "2026-12-01T09:00:00.000Z",
            chatId: "mobile-chat",
          },
        ],
        chatMemoryCount: 1,
        chatMemoriesTidiedAt: "2026-12-21T04:30:00.000Z",
        replyMemories: [
          {
            id: "mobile-reply-memory",
            content: replyMemory,
            kind: "FACT",
            scopeType: "SENDER",
            scopeValue: "enterprise-procurement@acme-logistics.example",
            updatedAt: "2026-12-02T09:00:00.000Z",
            sourceCount: 3,
            lastLearnedAt: "2026-12-02T09:00:00.000Z",
            lastSentReply: null,
          },
        ],
        replyMemoryCount: 1,
      },
    }),
  );
  await markAutomationOnboardingViewed(page);
  await page.goto(`/${emailAccountId}/about-you`);

  for (const content of [chatMemory, replyMemory]) {
    const row = page.locator('[data-slot="item"]', { hasText: content });
    await expect(row).toBeVisible();
    await expectNoHorizontalOverflow(row);
    await expectInViewportAfterScrolling(row, [
      row.getByRole("button", { name: "Edit" }),
      row.getByRole("button", { name: "Delete" }),
    ]);
  }
  await capturePlaywrightCheckpoint(page, testInfo, "mobile-about-you");
});

test("keeps chat suggestion cards and their buttons on phones", async ({
  page,
}, testInfo) => {
  const emailAccountId = await getEmailAccountId(page);
  const ruleName = "ProjectReceiptNotificationsAndUpdates".repeat(2);
  const patternTitle = "Forward supplier invoices to your accountant";
  await routeActivePremium(page);
  await page.route("**/api/user/assistant/suggestions", (route) =>
    route.fulfill({
      json: {
        suggestions: [
          {
            type: "rule-corrections",
            ruleId: "mobile-rule",
            ruleName,
            emailCount: 4,
            chatMessage: `Help me fix my "${ruleName}" rule.`,
          },
          {
            type: "repeated-task",
            id: "mobile-pattern",
            title: patternTitle,
            observation:
              "You forwarded 6 invoices to accountsreceivable.bookkeeping@northwindsupplies.example in the last month.",
            chatMessage:
              "Create a rule: When I receive an invoice, forward it to my accountant.",
          },
        ],
      },
    }),
  );
  await markAutomationOnboardingViewed(page);
  await page.goto(`/${emailAccountId}/assistant`);

  for (const [title, primaryButton] of [
    [ruleName, "Fix with chat"],
    [patternTitle, "Set it up"],
  ]) {
    const card = page.getByRole("listitem").filter({ hasText: title });
    await expect(card).toBeVisible({ timeout: 60_000 });
    await expectNoHorizontalOverflow(card);
    await expectInViewportAfterScrolling(card, [
      card.getByRole("button", { name: primaryButton }),
      card.getByRole("button", { name: "Not now" }),
    ]);
  }
  await capturePlaywrightCheckpoint(page, testInfo, "mobile-chat-suggestions");
});

async function expectNoHorizontalOverflow(locator: Locator) {
  await expect
    .poll(() =>
      locator.evaluate((element) => element.scrollWidth - element.clientWidth),
    )
    .toBeLessThanOrEqual(1);
  await expect
    .poll(() =>
      locator
        .page()
        .locator("html")
        .evaluate((element) => element.scrollWidth - element.clientWidth),
    )
    .toBeLessThanOrEqual(1);
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(
    locator.page().viewportSize()!.width,
  );
}

// Banners above the tabs, such as "All rules are disabled" for an account with
// no rules, can render after the first scroll and push the row down.
async function expectInViewportAfterScrolling(
  row: Locator,
  controls: Locator[],
) {
  await expect(async () => {
    await row.scrollIntoViewIfNeeded();
    for (const control of controls) await expectInViewport(control);
  }).toPass({ timeout: 15_000 });
}

async function expectInViewport(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(
    locator.page().viewportSize()!.width,
  );
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(
    locator.page().viewportSize()!.height,
  );
}

async function routeActivePremium(page: Page) {
  await page.route("**/api/user/me", async (route) => {
    // Retries if the server closes the idle connection this request reuses
    const response = await route.fetch({ maxRetries: 1 });
    const user = await response.json();
    await route.fulfill({
      response,
      json: {
        ...user,
        premium: {
          ...user.premium,
          tier: "PLUS_MONTHLY",
          stripeSubscriptionStatus: "active",
        },
      },
    });
  });
}

async function routeWithoutPremium(page: Page) {
  await page.route("**/api/user/me", async (route) => {
    const response = await route.fetch({ maxRetries: 1 });
    await route.fulfill({
      response,
      json: { ...(await response.json()), premium: null },
    });
  });
}
