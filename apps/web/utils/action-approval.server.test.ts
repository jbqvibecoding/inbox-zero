import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";
import {
  ActionApprovalStatus,
  ActionType,
  ExecutedActionStatus,
} from "@/generated/prisma/enums";
import { createEmailProvider } from "@/utils/email/provider";
import { runActionFunction } from "@/utils/ai/actions";
import { createTestLogger } from "@/__tests__/helpers";
import { ONE_DAY_MS } from "@/utils/date";
import { STOP_ASKING_STREAK } from "@/utils/action-approval";
import {
  approvePendingAction,
  getStopAskingSuggestions,
  rejectPendingAction,
} from "@/utils/action-approval.server";

vi.mock("@/utils/prisma");
vi.mock("@/utils/email/provider", () => ({
  createEmailProvider: vi.fn(),
}));
vi.mock("@/utils/ai/actions", () => ({
  runActionFunction: vi.fn(),
}));

const logger = createTestLogger();
const emailAccount = {
  id: "email-account-1",
  email: "user@example.com",
  userId: "user-1",
};
const incomingMessage = {
  id: "message-1",
  threadId: "thread-1",
  internalDate: "1767268800000", // 2026-01-01T12:00:00Z
  labelIds: ["INBOX"],
  headers: {
    from: "sender@example.com",
    to: "user@example.com",
    subject: "Invoice",
    date: "Thu, 1 Jan 2026 12:00:00 +0000",
  },
};

const client = {
  getMessage: vi.fn(),
  getThreadMessages: vi.fn(),
  isSentMessage: vi.fn((message: { labelIds?: string[] }) =>
    Boolean(message.labelIds?.includes("SENT")),
  ),
};

describe("approvePendingAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createEmailProvider).mockResolvedValue(client as never);
    client.getMessage.mockResolvedValue(incomingMessage);
    client.getThreadMessages.mockResolvedValue([incomingMessage]);
    prisma.executedAction.updateMany.mockResolvedValue({ count: 1 });
    vi.mocked(runActionFunction).mockResolvedValue({ success: true });
  });

  it("runs the action the user approved", async () => {
    prisma.executedAction.findFirst.mockResolvedValue(pendingAction() as never);

    const outcome = await approve();

    expect(outcome).toBe(ExecutedActionStatus.SUCCEEDED);
    expect(runActionFunction).toHaveBeenCalledTimes(1);
    expect(runActionFunction).toHaveBeenCalledWith(
      expect.objectContaining({
        action: expect.objectContaining({
          type: ActionType.FORWARD,
          to: "accountant@example.com",
        }),
      }),
    );
    expect(prisma.executedAction.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          approvalStatus: ActionApprovalStatus.APPROVED,
        }),
      }),
    );
  });

  it("does not run the action when another request decided it first", async () => {
    prisma.executedAction.findFirst.mockResolvedValue(pendingAction() as never);
    prisma.executedAction.updateMany.mockResolvedValue({ count: 0 });

    await expect(approve()).rejects.toThrow("no longer waiting for approval");

    expect(runActionFunction).not.toHaveBeenCalled();
  });

  it("refuses an action that is not waiting for approval", async () => {
    prisma.executedAction.findFirst.mockResolvedValue(null);

    await expect(approve()).rejects.toThrow("no longer waiting for approval");

    expect(runActionFunction).not.toHaveBeenCalled();
  });

  it("expires an approval older than seven days without running it", async () => {
    prisma.executedAction.findFirst.mockResolvedValue(
      pendingAction({
        createdAt: new Date(Date.now() - 8 * ONE_DAY_MS),
      }) as never,
    );

    const outcome = await approve();

    expect(outcome).toBe("EXPIRED");
    expect(runActionFunction).not.toHaveBeenCalled();
    expect(prisma.executedAction.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          approvalStatus: ActionApprovalStatus.EXPIRED,
        }),
      }),
    );
  });

  it("skips the action when the email no longer exists", async () => {
    prisma.executedAction.findFirst.mockResolvedValue(pendingAction() as never);
    client.getMessage.mockRejectedValue(
      new Error("Requested entity was not found."),
    );

    const outcome = await approve();

    expect(outcome).toBe("EMAIL_MISSING");
    expect(runActionFunction).not.toHaveBeenCalled();
    expect(prisma.executedAction.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          executionStatus: ExecutedActionStatus.SKIPPED,
        }),
      }),
    );
  });

  it("does not send a reply once the user has replied in the thread", async () => {
    prisma.executedAction.findFirst.mockResolvedValue(
      pendingAction({ type: ActionType.REPLY, to: null }) as never,
    );
    client.getThreadMessages.mockResolvedValue([
      incomingMessage,
      sentMessage({ id: "message-2", internalDate: "1767272400000" }), // 1h later
    ]);

    const outcome = await approve();

    expect(outcome).toBe("ALREADY_REPLIED");
    expect(runActionFunction).not.toHaveBeenCalled();
    expect(prisma.executedAction.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          approvalStatus: ActionApprovalStatus.EXPIRED,
        }),
      }),
    );
  });

  it("sends a reply when the user's messages in the thread came before the email", async () => {
    prisma.executedAction.findFirst.mockResolvedValue(
      pendingAction({ type: ActionType.REPLY, to: null }) as never,
    );
    client.getThreadMessages.mockResolvedValue([
      sentMessage({ id: "message-0", internalDate: "1767265200000" }), // 1h earlier
      incomingMessage,
    ]);

    const outcome = await approve();

    expect(outcome).toBe(ExecutedActionStatus.SUCCEEDED);
    expect(runActionFunction).toHaveBeenCalledTimes(1);
  });

  it("records a failure when the approved action throws", async () => {
    prisma.executedAction.findFirst.mockResolvedValue(pendingAction() as never);
    vi.mocked(runActionFunction).mockRejectedValue(new Error("Gmail is down"));

    const outcome = await approve();

    expect(outcome).toBe(ExecutedActionStatus.FAILED);
    expect(prisma.executedAction.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          executionStatus: ExecutedActionStatus.FAILED,
        }),
      }),
    );
  });
});

describe("rejectPendingAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("marks the action rejected without running it", async () => {
    prisma.executedAction.updateMany.mockResolvedValue({ count: 1 });

    await rejectPendingAction({
      executedActionId: "executed-action-1",
      emailAccountId: emailAccount.id,
    });

    expect(prisma.executedAction.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          approvalStatus: ActionApprovalStatus.REJECTED,
        }),
      }),
    );
    expect(runActionFunction).not.toHaveBeenCalled();
  });

  it("refuses an action that was already decided", async () => {
    prisma.executedAction.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      rejectPendingAction({
        executedActionId: "executed-action-1",
        emailAccountId: emailAccount.id,
      }),
    ).rejects.toThrow("no longer waiting for approval");
  });
});

describe("getStopAskingSuggestions", () => {
  const ruleSaved = new Date("2026-12-01T09:00:00.000Z");
  const actionAddedLater = new Date("2026-12-03T09:00:00.000Z");

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.action.findMany.mockResolvedValue([
      {
        type: ActionType.FORWARD,
        integrationName: null,
        updatedAt: ruleSaved,
        rule: { id: "rule-1", name: "Receipts" },
      },
      {
        type: ActionType.FORWARD,
        integrationName: null,
        updatedAt: actionAddedLater,
        rule: { id: "rule-1", name: "Receipts" },
      },
    ] as never);
    prisma.assistantSuggestionDismissal.findMany.mockResolvedValue([]);
  });

  it("suggests it after the user approved every recent request since the rule's actions changed", async () => {
    prisma.executedAction.findMany.mockResolvedValue(
      decisions(
        new Array(STOP_ASKING_STREAK).fill(ActionApprovalStatus.APPROVED),
      ),
    );

    const suggestions = await getStopAskingSuggestions({
      emailAccountId: emailAccount.id,
    });

    expect(suggestions).toEqual([
      {
        ruleId: "rule-1",
        ruleName: "Receipts",
        actionType: ActionType.FORWARD,
        integrationName: null,
      },
    ]);
    expect(prisma.executedAction.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          type: ActionType.FORWARD,
          approvalDecidedAt: { gte: actionAddedLater },
          executedRule: { emailAccountId: emailAccount.id, ruleId: "rule-1" },
        }),
        orderBy: { approvalDecidedAt: "desc" },
        take: STOP_ASKING_STREAK,
      }),
    );
  });

  it("starts a new streak when the user said Not now", async () => {
    const dismissedAt = new Date("2026-12-05T09:00:00.000Z");
    prisma.assistantSuggestionDismissal.findMany.mockResolvedValue([
      { key: "stop-asking:rule-1:FORWARD", dismissedAt },
    ] as never);
    prisma.executedAction.findMany.mockResolvedValue(
      decisions(
        new Array(STOP_ASKING_STREAK).fill(ActionApprovalStatus.APPROVED),
      ),
    );

    await getStopAskingSuggestions({ emailAccountId: emailAccount.id });

    expect(prisma.assistantSuggestionDismissal.findMany).toHaveBeenCalledWith({
      where: {
        emailAccountId: emailAccount.id,
        key: { in: ["stop-asking:rule-1:FORWARD"] },
      },
      select: { key: true, dismissedAt: true },
    });
    expect(prisma.executedAction.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          approvalDecidedAt: { gte: dismissedAt },
        }),
      }),
    );
  });

  it("counts each app in a rule on its own", async () => {
    prisma.action.findMany.mockResolvedValue(
      ["todoist", "linear"].map((integrationName) => ({
        type: ActionType.INTEGRATION,
        integrationName,
        updatedAt: ruleSaved,
        rule: { id: "rule-1", name: "Bugs" },
      })) as never,
    );
    prisma.executedAction.findMany.mockImplementation(((args: {
      where: { integrationName: string };
    }) =>
      Promise.resolve(
        args.where.integrationName === "linear"
          ? decisions(
              new Array(STOP_ASKING_STREAK).fill(ActionApprovalStatus.APPROVED),
            )
          : [],
      )) as never);

    const suggestions = await getStopAskingSuggestions({
      emailAccountId: emailAccount.id,
    });

    expect(suggestions).toEqual([
      {
        ruleId: "rule-1",
        ruleName: "Bugs",
        actionType: ActionType.INTEGRATION,
        integrationName: "linear",
      },
    ]);
  });

  it("does not suggest it when a recent request was rejected", async () => {
    prisma.executedAction.findMany.mockResolvedValue(
      decisions([
        ...new Array(STOP_ASKING_STREAK - 1).fill(
          ActionApprovalStatus.APPROVED,
        ),
        ActionApprovalStatus.REJECTED,
      ]),
    );

    const suggestions = await getStopAskingSuggestions({
      emailAccountId: emailAccount.id,
    });

    expect(suggestions).toEqual([]);
  });

  it("does not suggest it before enough decisions", async () => {
    prisma.executedAction.findMany.mockResolvedValue(
      decisions(
        new Array(STOP_ASKING_STREAK - 1).fill(ActionApprovalStatus.APPROVED),
      ),
    );

    const suggestions = await getStopAskingSuggestions({
      emailAccountId: emailAccount.id,
    });

    expect(suggestions).toEqual([]);
  });
});

function decisions(statuses: ActionApprovalStatus[]) {
  return statuses.map((approvalStatus) => ({ approvalStatus })) as never;
}

function approve() {
  return approvePendingAction({
    executedActionId: "executed-action-1",
    emailAccount,
    provider: "google",
    logger,
  });
}

function pendingAction(
  overrides: Partial<{
    type: ActionType;
    to: string | null;
    createdAt: Date;
  }> = {},
) {
  return {
    id: "executed-action-1",
    type: ActionType.FORWARD,
    to: "accountant@example.com",
    approvalStatus: ActionApprovalStatus.PENDING,
    createdAt: new Date(),
    executedRule: {
      id: "executed-rule-1",
      ruleId: "rule-1",
      messageId: incomingMessage.id,
      threadId: incomingMessage.threadId,
      emailAccountId: emailAccount.id,
      automated: true,
      reason: null,
      createdAt: new Date(),
    },
    ...overrides,
  };
}

function sentMessage({
  id,
  internalDate,
}: {
  id: string;
  internalDate: string;
}) {
  return {
    ...incomingMessage,
    id,
    internalDate,
    labelIds: ["SENT"],
    headers: { ...incomingMessage.headers, from: "user@example.com" },
  };
}
