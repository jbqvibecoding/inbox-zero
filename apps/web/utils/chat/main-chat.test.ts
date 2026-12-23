import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";
import { getOrCreateMainChatId, startOverMainChat } from "./main-chat";

vi.mock("@/utils/prisma");

describe("getOrCreateMainChatId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the existing main chat", async () => {
    prisma.chat.findUnique.mockResolvedValue({ id: "main-1" } as never);

    await expect(getOrCreateMainChatId("account-1")).resolves.toBe("main-1");
    expect(prisma.chat.createMany).not.toHaveBeenCalled();
  });

  it("uses the other tab's main chat when both create one at once", async () => {
    prisma.chat.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "from-other-tab" } as never);
    prisma.chat.createMany.mockResolvedValue({ count: 0 });

    await expect(getOrCreateMainChatId("account-1")).resolves.toBe(
      "from-other-tab",
    );
    expect(prisma.chat.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true }),
    );
  });
});

describe("startOverMainChat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("moves the old messages to history, dated in the user's timezone", async () => {
    prisma.chat.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "main-2" } as never);

    const chatId = await startOverMainChat({
      emailAccountId: "account-1",
      timezone: "America/Los_Angeles",
      // Still the 22nd in Los Angeles.
      now: new Date("2026-12-23T03:00:00Z"),
    });

    expect(chatId).toBe("main-2");
    expect(prisma.chat.updateMany).toHaveBeenCalledWith({
      where: { mainForEmailAccountId: "account-1", messages: { some: {} } },
      data: {
        mainForEmailAccountId: null,
        name: "Main chat until Dec 22, 2026",
      },
    });
  });
});
