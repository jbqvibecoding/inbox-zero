import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import prisma from "@/utils/__mocks__/prisma";
import {
  deleteChatMemoryAction,
  resetLearnedWritingStyleAction,
  updateReplyMemoryAction,
} from "@/utils/actions/about-you";

vi.mock("@/utils/prisma");
vi.mock("@/utils/auth", () => ({
  auth: vi.fn(async () => ({
    user: { id: "user-1", email: "user@example.com" },
  })),
}));

describe("About you actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.emailAccount.findUnique.mockResolvedValue({
      email: "user@example.com",
      account: { userId: "user-1", provider: "google" },
    } as any);
  });

  it("resets the learned style together with the preferences it is built from", async () => {
    prisma.replyMemory.deleteMany.mockReturnValue("delete-preferences" as any);
    prisma.emailAccount.update.mockReturnValue("clear-style" as any);
    prisma.$transaction.mockResolvedValue([] as any);

    const result = await resetLearnedWritingStyleAction("account-1");

    expect(result?.serverError).toBeUndefined();
    expect(prisma.replyMemory.deleteMany).toHaveBeenCalledWith({
      where: { emailAccountId: "account-1", kind: "PREFERENCE" },
    });
    expect(prisma.emailAccount.update).toHaveBeenCalledWith({
      where: { id: "account-1" },
      data: { learnedWritingStyle: null },
    });
    expect(prisma.$transaction).toHaveBeenCalledWith([
      "delete-preferences",
      "clear-style",
    ]);
  });

  it("explains when an edit would duplicate another memory", async () => {
    prisma.replyMemory.update.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
        meta: {
          target: [
            "emailAccountId",
            "kind",
            "scopeType",
            "scopeValue",
            "content",
          ],
        },
      }),
    );

    const result = await updateReplyMemoryAction("account-1", {
      id: "memory-1",
      content: "Invoices go to billing@acme.com.",
    });

    expect(prisma.replyMemory.update).toHaveBeenCalledWith({
      where: { id: "memory-1", emailAccountId: "account-1" },
      data: { content: "Invoices go to billing@acme.com." },
    });
    expect(result?.serverError).toBe("You already have this memory.");
  });

  it("only deletes memories that belong to the account", async () => {
    prisma.chatMemory.deleteMany.mockResolvedValue({ count: 0 });

    const result = await deleteChatMemoryAction("account-1", {
      id: "memory-from-another-account",
    });

    expect(result?.serverError).toBeUndefined();
    expect(prisma.chatMemory.deleteMany).toHaveBeenCalledWith({
      where: { id: "memory-from-another-account", emailAccountId: "account-1" },
    });
  });
});
