import { expect, type Page } from "@playwright/test";
import { test } from "../playwright-test";
import { getEmailAccountId } from "../account-test-helpers";
import { capturePlaywrightCheckpoint } from "../playwright-evidence";
import {
  cleanupRoutinesFixture,
  markAutomationOnboardingViewed,
  prepareRoutinesFixture,
  type RoutinesFixture,
} from "../automation/automation-tabs-test-helpers";
import {
  deleteAllChats,
  getChatTab,
  hasUnreadResults,
  seedLongChat,
  seedRoutineThread,
} from "./chat-test-helpers";

const EMULATED_REPLY = "Emulated response.";
const ROUTINE_NAME = "Morning briefing";
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

test.use({ timezoneId: "UTC" });

let fixture: RoutinesFixture | undefined;
let emailAccountId: string;

test.beforeEach(async ({ page }) => {
  fixture = undefined;
  emailAccountId = await getEmailAccountId(page);
  fixture = await prepareRoutinesFixture(emailAccountId);
  await deleteAllChats(emailAccountId);
});

test.afterEach(async () => {
  if (!fixture) return;
  await deleteAllChats(emailAccountId);
  await cleanupRoutinesFixture(fixture);
});

test("returns to the main chat, which can start over", async ({
  page,
}, testInfo) => {
  const conversation = page.getByRole("log");
  await openChat(page);
  await expect(getChatTab(page, "Main chat")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await sendMessage(page, "Plan my day");
  await expect(conversation.getByText(EMULATED_REPLY)).toBeVisible({
    timeout: 60_000,
  });

  await openChat(page);
  await expect(conversation.getByText("Plan my day")).toBeVisible();
  await expect(conversation.getByText(EMULATED_REPLY)).toBeVisible();

  // Anything else gets a thread named after its first message.
  await page.getByRole("button", { name: "New Chat" }).click();
  await expect(getChatTab(page, "New chat")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await sendMessage(page, "Find my flight receipts");
  await expect(conversation.getByText(EMULATED_REPLY)).toBeVisible({
    timeout: 60_000,
  });
  await expect(getChatTab(page, "Find my flight receipts")).toHaveAttribute(
    "aria-current",
    "page",
  );

  await openHistory(page);
  await expect(
    page.getByRole("menuitem", { name: "Find my flight receipts" }),
  ).toBeVisible();
  await capturePlaywrightCheckpoint(page, testInfo, "chat-history-menu");
  await openChatOptions(page, "Main chat");
  for (const name of ["Pin", "Rename", "Delete"]) {
    await expect(page.getByRole("menuitem", { name })).toHaveCount(0);
  }
  await page.getByRole("menuitem", { name: "Start over" }).click();

  await expect(getChatTab(page, "Main chat")).toHaveAttribute(
    "aria-current",
    "page",
    { timeout: 60_000 },
  );
  await expect(
    page.getByRole("button", { name: "Help me handle my inbox today" }),
  ).toBeVisible();
  await expect(conversation).toHaveCount(0);

  await openHistory(page);
  await page.getByRole("menuitem", { name: /^Main chat until / }).click();
  await expect(conversation.getByText("Plan my day")).toBeVisible();
});

test("keeps a routine's results in a chat the user can pin and ask about", async ({
  page,
}, testInfo) => {
  const now = Date.now();
  await seedRoutineThread(emailAccountId, [
    buildRun({
      ranAt: new Date(now - ONE_DAY_MS),
      headline: "A quiet day with one reply to send.",
    }),
    buildRun({
      ranAt: new Date(now),
      headline: "Three things need you before noon.",
    }),
  ]);

  await openChat(page);
  const history = page.getByRole("button", { name: "Chat History" });
  await expect(history).toContainText("New results");
  await openHistory(page);
  await openChatOptions(page, ROUTINE_NAME);
  await page.getByRole("menuitem", { name: "Pin", exact: true }).click();
  await expect(page.getByText("Pinned", { exact: true })).toBeVisible({
    timeout: 60_000,
  });
  // The rest of the page has no roles while the menu is open.
  await page.keyboard.press("Escape");
  const tab = getChatTab(page, ROUTINE_NAME);
  await expect(tab).toContainText("New results");
  await expect(history).not.toContainText("New results");
  await capturePlaywrightCheckpoint(page, testInfo, "chat-pinned-tab");

  await tab.click();
  const conversation = page.getByRole("log");
  await expect(
    conversation.getByText("Three things need you before noon."),
  ).toBeVisible();
  await expect(conversation.getByText(/^Yesterday, /)).toBeVisible();
  await expect(conversation.getByText(/^Today, /)).toBeVisible();
  await expect.poll(() => hasUnreadResults()).toBe(false);
  await expect(tab).not.toContainText("New results");

  await sendMessage(page, "Which one should I start with?");
  await expect(conversation.getByText(EMULATED_REPLY)).toBeVisible({
    timeout: 60_000,
  });
  await capturePlaywrightCheckpoint(page, testInfo, "chat-routine-thread");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      page
        .locator("html")
        .evaluate((element) => element.scrollWidth - element.clientWidth),
    )
    .toBeLessThanOrEqual(1);
  await expect(page.getByTestId("chat-input")).toBeInViewport();
  const sidebarButton = await page
    .getByRole("button", { name: "Toggle Sidebar" })
    .boundingBox();
  const tabs = await page
    .getByRole("navigation", { name: "Chats" })
    .boundingBox();
  expect(tabs?.x).toBeGreaterThan(
    (sidebarButton?.x ?? 0) + (sidebarButton?.width ?? 0),
  );
  await capturePlaywrightCheckpoint(
    page,
    testInfo,
    "chat-routine-thread-phone",
  );
  await page.setViewportSize({ width: 1280, height: 720 });

  // The Routines tab links to the same chat.
  await markAutomationOnboardingViewed(page);
  await page.goto(`/${emailAccountId}/automation?tab=routines`);
  await page
    .getByRole("link", { name: `Open chat for ${ROUTINE_NAME}` })
    .click({ timeout: 60_000 });
  await expect(
    conversation.getByText("Which one should I start with?"),
  ).toBeVisible({ timeout: 60_000 });
});

test("opens long chats at the end and loads earlier messages on request", async ({
  page,
}) => {
  const chatId = await seedLongChat(emailAccountId, { messageCount: 130 });
  await page.goto(`/${emailAccountId}/assistant?chatId=${chatId}`);
  const message = (number: number) =>
    page.getByRole("log").getByText(`Message ${number}`, { exact: true });
  await expect(message(130)).toBeInViewport({ timeout: 60_000 });
  await expect(message(30)).toHaveCount(0);

  const showEarlier = page.getByRole("button", {
    name: "Show earlier messages",
  });
  await showEarlier.scrollIntoViewIfNeeded();
  await expect(message(31)).toBeInViewport();
  await showEarlier.click();

  // The user keeps their place, with the earlier messages above it.
  await expect(message(1)).toHaveCount(1);
  await expect(message(31)).toBeInViewport();
  await expect(message(1)).not.toBeInViewport();
  await expect(showEarlier).toHaveCount(0);
});

async function openChat(page: Page) {
  await page.goto(`/${emailAccountId}/assistant`);
  await expect(page.getByTestId("chat-input")).toBeVisible({ timeout: 60_000 });
}

async function sendMessage(page: Page, text: string) {
  await page.getByTestId("chat-input").fill(text);
  await page.getByTestId("chat-input").press("Enter");
}

async function openHistory(page: Page) {
  await page.getByRole("button", { name: "Chat History" }).click();
}

async function openChatOptions(page: Page, name: string) {
  await page
    .getByRole("menuitem", { name })
    .locator("..")
    .getByRole("button", { name: "Chat options" })
    .click();
}

function buildRun({ ranAt, headline }: { ranAt: Date; headline: string }) {
  return {
    name: ROUTINE_NAME,
    ranAt: ranAt.toISOString(),
    headline,
    items: [
      {
        text: "Reply to Harper about the project labels. They need your answer before the review this afternoon.",
        email: {
          messageId: "msg_playwright_label",
          threadId: "thr_playwright_label",
          externalUrl: null,
          from: "Harper Example <harper@example.com>",
          subject: "Project Label Message",
          date: new Date(ranAt.getTime() - 60 * 60 * 1000).toISOString(),
        },
      },
      {
        text: "Budget review at 11:00 AM has no agenda yet.",
        email: null,
      },
      { text: "2 actions are waiting for your approval.", email: null },
    ],
  };
}
