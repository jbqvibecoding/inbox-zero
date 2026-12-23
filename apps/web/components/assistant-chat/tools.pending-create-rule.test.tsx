/** @vitest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useAction } from "next-safe-action/hooks";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionType } from "@/generated/prisma/enums";
import { useDialogState } from "@/hooks/useDialogState";
import { useChat } from "@/providers/ChatProvider";
import { useAccount } from "@/providers/EmailAccountProvider";
import { confirmAssistantCreateRule } from "@/utils/actions/assistant-chat";

vi.mock("@/utils/actions/assistant-chat", () => ({
  confirmAssistantCreateRule: vi.fn(),
  confirmAssistantEmailAction: vi.fn(),
  confirmAssistantSaveMemory: vi.fn(),
}));
vi.mock("@/utils/actions/rule", () => ({
  deleteRuleAction: vi.fn(),
  toggleRuleAction: vi.fn(),
}));
vi.mock("next-safe-action/hooks", () => ({
  useAction: vi.fn(),
}));
vi.mock("@/providers/EmailAccountProvider", () => ({
  useAccount: vi.fn(),
}));
vi.mock("@/providers/ChatProvider", () => ({
  useChat: vi.fn(),
}));
vi.mock("nuqs", () => ({
  useQueryState: vi.fn(),
}));
vi.mock("@/app/(app)/[emailAccountId]/assistant/RuleDialog", () => ({
  RuleDialog: () => null,
}));
vi.mock("@/hooks/useDialogState", () => ({
  useDialogState: vi.fn(),
}));
vi.mock("@/components/assistant-chat/inline-email-card", () => ({
  InlineEmailCard: () => null,
}));
vi.mock("@/components/Toast", () => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

import { PendingCreateRuleToolCard } from "@/components/assistant-chat/tools";

afterEach(() => {
  cleanup();
});

describe("PendingCreateRuleToolCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useAccount).mockReturnValue({
      emailAccountId: "email-account-id",
      provider: "google",
    } as ReturnType<typeof useAccount>);
    vi.mocked(useAction).mockReturnValue({
      executeAsync: vi.fn(),
    } as unknown as ReturnType<typeof useAction>);
    vi.mocked(useDialogState).mockReturnValue({
      isOpen: false,
      data: undefined,
      onOpen: vi.fn(),
      onClose: vi.fn(),
    } as unknown as ReturnType<typeof useDialogState>);
    vi.mocked(useChat).mockReturnValue({
      chatId: "chat-id",
    } as ReturnType<typeof useChat>);
    vi.mocked(confirmAssistantCreateRule).mockResolvedValue({
      data: { ruleId: "rule-id" },
    } as Awaited<ReturnType<typeof confirmAssistantCreateRule>>);
  });

  it("creates the rule with Ask me first when the user chooses it", async () => {
    renderCard(forwardAction({ requireApproval: null }));

    expect(
      screen.queryByRole("button", { name: "Create & enable rule" }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Create with Ask me first" }),
    );

    await waitFor(() =>
      expect(confirmAssistantCreateRule).toHaveBeenCalledWith(
        "email-account-id",
        {
          chatId: "chat-id",
          chatMessageId: "message-id",
          toolCallId: "tool-call-id",
          askFirst: true,
        },
      ),
    );
    expect(await screen.findByText("· Ask me first")).toBeTruthy();
  });

  it("keeps a single create button when every action already asks first", () => {
    renderCard(forwardAction({ requireApproval: true }));

    expect(
      screen.getByRole("button", { name: "Create & enable rule" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Create with Ask me first" }),
    ).toBeNull();
  });

  it("shows what a Linear action will do and that it asks first by default", () => {
    renderCard({
      type: ActionType.INTEGRATION,
      integration: "linear",
      fields: { team: "Engineering" },
      requireApproval: null,
    } as CardAction);

    expect(screen.getByText("Create Linear issue")).toBeTruthy();
    expect(screen.getByText("Team: Engineering")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Create with Ask me first" }),
    ).toBeNull();
  });
});

type CardProps = ComponentProps<typeof PendingCreateRuleToolCard>;
type CardAction = CardProps["args"]["actions"][number];

function forwardAction({
  requireApproval,
}: {
  requireApproval: boolean | null;
}): CardAction {
  return {
    type: ActionType.FORWARD,
    fields: { to: "{{the address the email asks to forward to}}" },
    requireApproval,
  };
}

function renderCard(action: CardAction) {
  return render(
    <PendingCreateRuleToolCard
      args={{
        name: "Invoices",
        condition: {
          aiInstructions: "Invoices from vendors",
          static: null,
          conditionalOperator: null,
        },
        actions: [action],
      }}
      output={{
        success: true,
        actionType: "create_rule",
        requiresConfirmation: true,
        confirmationState: "pending",
        riskMessages: [
          "High Risk: The AI can send emails to any address. A malicious actor could use this to send spam or other unwanted emails on your behalf.",
        ],
      }}
      chatMessageId="message-id"
      toolCallId="tool-call-id"
      disableConfirm={false}
    />,
  );
}
