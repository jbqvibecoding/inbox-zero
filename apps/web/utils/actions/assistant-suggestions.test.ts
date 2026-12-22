import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";
import {
  decidePatternSuggestionAction,
  dismissAssistantSuggestionAction,
} from "@/utils/actions/assistant-suggestions";

vi.mock("@/utils/prisma");
vi.mock("@/utils/auth", () => ({
  auth: vi.fn(async () => ({
    user: { id: "user-1", email: "user@example.com" },
  })),
}));

describe("dismissAssistantSuggestionAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.emailAccount.findUnique.mockResolvedValue({
      email: "user@example.com",
      account: { userId: "user-1", provider: "google" },
    } as never);
  });

  it("records Not now for one card of this account, restarting its wait on a repeat", async () => {
    const result = await dismissAssistantSuggestionAction("account-1", {
      type: "stop-asking",
      ruleId: "rule-1",
      actionType: "FORWARD",
    });

    expect(result?.serverError).toBeUndefined();
    expect(prisma.assistantSuggestionDismissal.upsert).toHaveBeenCalledWith({
      where: {
        emailAccountId_key: {
          emailAccountId: "account-1",
          key: "stop-asking:rule-1:FORWARD",
        },
      },
      create: {
        emailAccountId: "account-1",
        key: "stop-asking:rule-1:FORWARD",
      },
      update: { dismissedAt: expect.any(Date) },
    });
  });

  it("rejects a card type it doesn't know", async () => {
    const result = await dismissAssistantSuggestionAction("account-1", {
      type: "anything",
    } as never);

    expect(result?.validationErrors).toBeDefined();
    expect(prisma.assistantSuggestionDismissal.upsert).not.toHaveBeenCalled();
  });
});

describe("decidePatternSuggestionAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.emailAccount.findUnique.mockResolvedValue({
      email: "user@example.com",
      account: { userId: "user-1", provider: "google" },
    } as never);
  });

  it("decides only a pending suggestion of this account", async () => {
    const result = await decidePatternSuggestionAction("account-1", {
      id: "pattern-1",
      decision: "DISMISSED",
    });

    expect(result?.serverError).toBeUndefined();
    expect(prisma.assistantPatternSuggestion.updateMany).toHaveBeenCalledWith({
      where: {
        id: "pattern-1",
        emailAccountId: "account-1",
        status: "PENDING",
      },
      data: { status: "DISMISSED", decidedAt: expect.any(Date) },
    });
  });

  it("can't set a suggestion back to pending", async () => {
    const result = await decidePatternSuggestionAction("account-1", {
      id: "pattern-1",
      decision: "PENDING",
    } as never);

    expect(result?.validationErrors).toBeDefined();
    expect(prisma.assistantPatternSuggestion.updateMany).not.toHaveBeenCalled();
  });
});
