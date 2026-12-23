/** @vitest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PendingIntegrationChangeCard } from "@/components/assistant-chat/integration-change-card";
import { confirmAssistantIntegrationChange } from "@/utils/actions/assistant-chat";
import type { PendingIntegrationChangeToolOutput } from "@/utils/actions/assistant-chat.validation";

vi.mock("@/utils/actions/assistant-chat", () => ({
  confirmAssistantIntegrationChange: vi.fn(),
}));
vi.mock("@/providers/EmailAccountProvider", () => ({
  useAccount: () => ({ emailAccountId: "email-account-id" }),
}));
vi.mock("@/providers/ChatProvider", () => ({
  useChat: () => ({ chatId: "chat-id" }),
}));

afterEach(cleanup);

describe("PendingIntegrationChangeCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows everything the app will get, including fields it would clear", () => {
    renderCard({
      change: {
        integration: "todoist",
        app: "Todoist",
        tool: "add-tasks",
        args: {
          tasks: [
            { content: "Call Sam", labels: ["work", "calls"] },
            { content: "Call Ana", dueString: "", isUrgent: false },
          ],
          projectId: null,
          options: {},
        },
      },
    });

    expect(screen.getByRole("heading").textContent).toBe(
      "Add tasks in Todoist",
    );
    expect(getDetails()).toEqual([
      ["Tasks 1 › Labels", "work, calls"],
      ["Tasks 1 › Content", "Call Sam"],
      ["Tasks 2 › Content", "Call Ana"],
      ["Tasks 2 › Is urgent", "No"],
      ["Tasks 2 › Due string", "(empty)"],
      ["Options", "(empty)"],
      ["Project id", "(empty)"],
    ]);
  });

  it("keeps the fields in place when the saved chat reorders them", () => {
    const change = { integration: "attio", app: "Attio", tool: "create-note" };
    renderCard({
      change: {
        ...change,
        args: { parent_object: "companies", title: "Product review" },
      },
    });
    const prepared = getDetails();
    cleanup();

    renderCard({
      change: {
        ...change,
        args: { title: "Product review", parent_object: "companies" },
      },
    });

    expect(getDetails()).toEqual(prepared);
  });

  it("links to the change once it's made", async () => {
    vi.mocked(confirmAssistantIntegrationChange).mockResolvedValue({
      data: {
        success: true,
        confirmationState: "confirmed",
        confirmationResult: {
          confirmedAt: "2026-12-23T08:00:00.000Z",
          url: "https://linear.app/acme/issue/ENG-1",
        },
      },
    });
    renderCard();

    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    const link = await screen.findByRole("link", { name: "Open in Linear" });
    expect(link.getAttribute("href")).toBe(
      "https://linear.app/acme/issue/ENG-1",
    );
    expect(screen.getByText("Done")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(confirmAssistantIntegrationChange).toHaveBeenCalledWith(
      "email-account-id",
      { chatId: "chat-id", chatMessageId: "message-id", toolCallId: "call-id" },
    );
  });

  it("says what went wrong and lets the user try again", async () => {
    vi.mocked(confirmAssistantIntegrationChange).mockResolvedValue({
      serverError: "Linear didn't accept this change: Team not found",
    });
    renderCard({ confirmationError: "An earlier error" });
    expect(screen.getByText("An earlier error")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));

    await screen.findByText("Linear didn't accept this change: Team not found");
    expect(screen.queryByText("An earlier error")).toBeNull();
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Confirm" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
  });

  it("can't be confirmed again after an attempt that was cut off", () => {
    renderCard({ confirmationState: "processing" });

    expect(screen.getByText(/^Already sent\. Check Linear/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  });
});

function renderCard(output: Partial<PendingIntegrationChangeToolOutput> = {}) {
  render(
    <PendingIntegrationChangeCard
      output={{
        success: true,
        actionType: "change_integration",
        requiresConfirmation: true,
        confirmationState: "pending",
        change: {
          integration: "linear",
          app: "Linear",
          tool: "save_issue",
          args: { title: "Fix login", team: "team-1" },
        },
        ...output,
      }}
      chatMessageId="message-id"
      toolCallId="call-id"
      disableConfirm={false}
    />,
  );
}

function getDetails() {
  return screen
    .getAllByRole("term")
    .map((term) => [
      term.textContent,
      term.parentElement?.querySelector("dd")?.textContent,
    ]);
}
