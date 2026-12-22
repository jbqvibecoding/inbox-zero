import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestLogger } from "@/__tests__/helpers";
import prisma from "@/utils/__mocks__/prisma";

const { mockCreateGenerateObject, mockGenerateObject } = vi.hoisted(() => ({
  mockCreateGenerateObject: vi.fn(),
  mockGenerateObject: vi.fn(),
}));

vi.mock("@/utils/prisma");
vi.mock("@/utils/llms/model", () => ({
  getModel: vi.fn(() => ({ model: {}, providerOptions: undefined })),
}));
vi.mock("@/utils/llms", () => ({
  createGenerateObject: mockCreateGenerateObject,
}));

import { consolidateChatMemoriesForAccount } from "./consolidate-chat-memories";

const logger = createTestLogger();

describe("consolidateChatMemoriesForAccount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreateGenerateObject.mockReturnValue(mockGenerateObject);
    prisma.emailAccount.findUnique.mockResolvedValue(getAccount() as never);
    prisma.chatMemory.findMany.mockResolvedValue(getMemories(6) as never);
  });

  it("merges duplicates into the newest memory and removes replaced ones in one transaction", async () => {
    mockGenerateObject.mockResolvedValue({
      object: {
        merges: [{ memoryIds: ["m1", "m4"], content: "Merged memory" }],
        outdated: [{ memoryId: "m2", replacedById: "m5" }],
      },
    });

    const result = await consolidateChatMemoriesForAccount({
      emailAccountId: "ea-1",
      logger,
    });

    expect(result).toEqual({ status: "tidied", merged: 1, removed: 2 });
    const tidiedAt =
      prisma.emailAccount.update.mock.calls[0][0].data.chatMemoriesTidiedAt;
    expect(tidiedAt).toBeInstanceOf(Date);
    expect(prisma.chatMemory.update).toHaveBeenCalledWith({
      where: { id: "m4", emailAccountId: "ea-1" },
      data: { content: "Merged memory", updatedAt: tidiedAt },
    });
    expect(prisma.chatMemory.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["m1", "m2"] }, emailAccountId: "ea-1" },
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction.mock.calls[0][0]).toHaveLength(3);
  });

  it("applies only the suggestions it can verify", async () => {
    mockGenerateObject.mockResolvedValue({
      object: {
        merges: [
          { memoryIds: ["m1", "unknown"], content: "Only one real memory" },
          { memoryIds: ["m2", "m3"], content: "x".repeat(1001) },
          { memoryIds: ["m4", "m5"], content: "Valid merge" },
          { memoryIds: ["m5", "m6"], content: "Reuses a merged memory" },
        ],
        outdated: [
          { memoryId: "m6", replacedById: "m1" },
          { memoryId: "m3", replacedById: "m3" },
          { memoryId: "m4", replacedById: "m6" },
          { memoryId: "m1", replacedById: "m2" },
          { memoryId: "m2", replacedById: "m3" },
        ],
      },
    });

    await consolidateChatMemoriesForAccount({
      emailAccountId: "ea-1",
      logger,
    });

    expect(prisma.chatMemory.update).toHaveBeenCalledTimes(1);
    expect(prisma.chatMemory.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "m5", emailAccountId: "ea-1" },
        data: expect.objectContaining({ content: "Valid merge" }),
      }),
    );
    // m1 is replaced by m2, which m3 replaces in turn.
    expect(prisma.chatMemory.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["m4", "m1", "m2"] }, emailAccountId: "ea-1" },
    });
  });

  it("does not call the model when no memory changed since the last tidy", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue(
      getAccount({
        chatMemoriesTidiedAt: new Date("2026-12-10T04:30:00Z"),
      }) as never,
    );

    const result = await consolidateChatMemoriesForAccount({
      emailAccountId: "ea-1",
      logger,
    });

    expect(result).toEqual({ status: "skipped", reason: "unchanged" });
    expect(mockGenerateObject).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("marks a few memories as reviewed so the account is not picked again every night", async () => {
    prisma.chatMemory.findMany.mockResolvedValue(getMemories(3) as never);

    const result = await consolidateChatMemoriesForAccount({
      emailAccountId: "ea-1",
      logger,
    });

    expect(result).toEqual({ status: "skipped", reason: "too_few_memories" });
    expect(mockGenerateObject).not.toHaveBeenCalled();
    expect(prisma.emailAccount.update).toHaveBeenCalledWith({
      where: { id: "ea-1" },
      data: { chatMemoriesTidiedAt: expect.any(Date) },
    });
  });

  it("skips accounts without AI access", async () => {
    prisma.emailAccount.findUnique.mockResolvedValue(
      getAccount({
        user: {
          aiProvider: null,
          aiModel: null,
          aiApiKey: null,
          premium: null,
        },
      }) as never,
    );

    const result = await consolidateChatMemoriesForAccount({
      emailAccountId: "ea-1",
      logger,
    });

    expect(result).toEqual({ status: "skipped", reason: "no_ai_access" });
    expect(prisma.chatMemory.findMany).not.toHaveBeenCalled();
    expect(mockGenerateObject).not.toHaveBeenCalled();
  });
});

function getAccount(overrides: Record<string, unknown> = {}) {
  return {
    id: "ea-1",
    userId: "user-1",
    email: "user@example.com",
    about: null,
    multiRuleSelectionEnabled: false,
    sensitiveDataPolicy: null,
    timezone: null,
    calendarBookingLink: null,
    chatMemoriesTidiedAt: null,
    user: {
      aiProvider: null,
      aiModel: null,
      aiApiKey: null,
      premium: {
        tier: "PLUS_MONTHLY",
        stripeSubscriptionStatus: "active",
        lemonSqueezyRenewsAt: null,
        appleExpiresAt: null,
        appleRevokedAt: null,
        appleSubscriptionStatus: null,
        adminGrantExpiresAt: null,
        adminGrantTier: null,
      },
    },
    account: { provider: "google" },
    ...overrides,
  };
}

// m1 is the oldest; newest first, as the query returns them.
function getMemories(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(`2026-12-0${index + 1}T09:00:00Z`);
    return {
      id: `m${index + 1}`,
      content: `Memory ${index + 1}`,
      createdAt: date,
      updatedAt: date,
    };
  }).reverse();
}
