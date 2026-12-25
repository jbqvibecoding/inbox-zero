import { createTelegramAdapter } from "@chat-adapter/telegram";
import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";
import { createTestLogger } from "@/__tests__/helpers";
import {
  ActionApprovalStatus,
  ActionType,
  ExecutedActionStatus,
  MessagingProvider,
  MessagingRoutePurpose,
  MessagingRouteTargetType,
} from "@/generated/prisma/enums";
import { STOP_ASKING_STREAK } from "@/utils/action-approval";
import {
  approvePendingAction,
  getStopAskingSuggestions,
  rejectPendingAction,
} from "@/utils/action-approval.server";
import { SafeError } from "@/utils/error";
import {
  APPROVAL_REQUEST_ACTION_IDS,
  handleApprovalRequestAction,
  sendApprovalRequests,
  updateApprovalRequestCards,
} from "@/utils/messaging/approval-requests";
import {
  postMessageWithJoin,
  resolveSlackRouteDestination,
} from "@/utils/messaging/providers/slack/send";

const { slackChatUpdate, teamsAdapter, telegramAdapter } = vi.hoisted(() => ({
  slackChatUpdate: vi.fn(),
  teamsAdapter: {
    openDM: vi.fn(),
    postMessage: vi.fn(),
    editMessage: vi.fn(),
  },
  telegramAdapter: { current: null as unknown },
}));

vi.mock("@/utils/prisma");
vi.mock("@/utils/messaging/providers/slack/client", () => ({
  createSlackClient: vi.fn(() => ({ chat: { update: slackChatUpdate } })),
}));
vi.mock("@/utils/messaging/providers/slack/send", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/utils/messaging/providers/slack/send")
  >()),
  resolveSlackRouteDestination: vi.fn(),
  postMessageWithJoin: vi.fn(),
}));
vi.mock("@/utils/messaging/chat-sdk/adapters", () => ({
  getMessagingAdapterRegistry: () => ({
    typedAdapters: {
      teams: teamsAdapter,
      telegram: telegramAdapter.current,
    },
  }),
}));
vi.mock("@/utils/action-approval.server", () => ({
  approvePendingAction: vi.fn(),
  getStopAskingSuggestions: vi.fn(),
  rejectPendingAction: vi.fn(),
}));

const logger = createTestLogger();

// The length of a real cuid, which sets the size of Telegram button payloads.
const ACTION_ID = "cm4x7k2p90000abcdefghijkl";
const [APPROVE_ACTION_ID, REJECT_ACTION_ID] = APPROVAL_REQUEST_ACTION_IDS;

const forwardAction = {
  id: ACTION_ID,
  type: ActionType.FORWARD,
  to: "accountant@example.com",
  cc: null,
  bcc: null,
  subject: null,
  content: "Please file this invoice.",
  url: null,
  integrationName: null,
  integrationToolName: null,
  integrationArgs: null,
};

const email = {
  headers: {
    from: "Billing <billing@vendor.example>",
    to: "user@example.com",
    subject: "Invoice #42",
    date: "2026-12-14T10:00:00.000Z",
  },
  snippet: "Your invoice is attached.",
  textPlain: "Your invoice is attached.",
  textHtml: undefined,
};

const slackChannel = {
  id: "slack-channel",
  provider: MessagingProvider.SLACK,
  isConnected: true,
  accessToken: "xoxb-token",
  teamId: "T_TEAM",
  providerUserId: "U_OWNER",
  routes: [
    {
      purpose: MessagingRoutePurpose.APPROVALS,
      targetType: MessagingRouteTargetType.CHANNEL,
      targetId: "C_APPROVALS",
    },
  ],
};

const teamsChannel = {
  id: "teams-channel",
  provider: MessagingProvider.TEAMS,
  isConnected: true,
  accessToken: null,
  teamId: "tenant-1",
  providerUserId: "29:teams-owner",
  routes: [
    {
      purpose: MessagingRoutePurpose.APPROVALS,
      targetType: MessagingRouteTargetType.DIRECT_MESSAGE,
      targetId: "29:teams-owner",
    },
  ],
};

const telegramChannel = {
  id: "telegram-channel",
  provider: MessagingProvider.TELEGRAM,
  isConnected: true,
  accessToken: null,
  teamId: "5550001",
  providerUserId: "5550001",
  routes: [
    {
      purpose: MessagingRoutePurpose.APPROVALS,
      targetType: MessagingRouteTargetType.DIRECT_MESSAGE,
      targetId: "5550001",
    },
  ],
};

const slackDelivery = {
  messagingChannelId: "slack-channel",
  provider: MessagingProvider.SLACK,
  providerThreadId: "C_APPROVALS",
  providerMessageId: "1700000000.000100",
};

const teamsDelivery = {
  messagingChannelId: "teams-channel",
  provider: MessagingProvider.TEAMS,
  providerThreadId: "teams-thread",
  providerMessageId: "teams-message",
};

describe("sendApprovalRequests", () => {
  let telegramFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(resolveSlackRouteDestination).mockResolvedValue("C_APPROVALS");
    vi.mocked(postMessageWithJoin).mockResolvedValue("1700000000.000100");
    teamsAdapter.openDM.mockResolvedValue("teams-thread");
    teamsAdapter.postMessage.mockResolvedValue({ id: "teams-message" });

    const adapter = createTelegramAdapter({ botToken: "123:test-token" });
    telegramFetch = vi.fn().mockResolvedValue({
      message_id: 77,
      date: 1_700_000_000,
      chat: { id: 5_550_001, type: "private" },
      text: "Approval needed",
    });
    Object.assign(adapter, { telegramFetch });
    telegramAdapter.current = adapter;
  });

  it("posts a card to every app with approval requests on and stores where each went", async () => {
    prisma.messagingChannel.findMany.mockResolvedValue([
      slackChannel,
      teamsChannel,
      telegramChannel,
    ] as any);

    await sendApprovalRequests({
      emailAccountId: "account-1",
      ruleName: "Receipts",
      actions: [forwardAction],
      email,
      logger,
    });

    expect(prisma.messagingChannel.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          emailAccountId: "account-1",
          isConnected: true,
          routes: { some: { purpose: MessagingRoutePurpose.APPROVALS } },
        }),
      }),
    );

    const slackMessage = vi.mocked(postMessageWithJoin).mock.calls[0]?.[2];
    expect(slackMessage?.text).toContain("Approval needed");
    expect(slackMessage?.text).toContain("accountant@example.com");
    expect(slackMessage?.text).toContain("Receipts");
    expect(slackMessage?.text).toContain("Invoice #42");
    expect(JSON.stringify(slackMessage?.blocks)).toContain(APPROVE_ACTION_ID);

    const teamsCard = teamsAdapter.postMessage.mock.calls[0]?.[1];
    expect(JSON.stringify(teamsCard)).toContain("AI-generated content");

    expect(prisma.executedAction.update).toHaveBeenCalledTimes(1);
    const storedDeliveries = vi.mocked(prisma.executedAction.update).mock
      .calls[0]?.[0].data.approvalNotifications;
    expect(storedDeliveries).toEqual(
      expect.arrayContaining([
        slackDelivery,
        teamsDelivery,
        {
          messagingChannelId: "telegram-channel",
          provider: MessagingProvider.TELEGRAM,
          providerThreadId: "telegram:5550001",
          providerMessageId: "5550001:77",
        },
      ]),
    );
  });

  it("shows everything a Linear issue will say", async () => {
    prisma.messagingChannel.findMany.mockResolvedValue([slackChannel] as any);

    await sendApprovalRequests({
      emailAccountId: "account-1",
      ruleName: "Bugs",
      actions: [
        {
          ...forwardAction,
          type: ActionType.INTEGRATION,
          to: null,
          content: null,
          integrationName: "linear",
          integrationToolName: "save_issue",
          integrationArgs: {
            team: "team-1",
            teamName: "Engineering",
            title: "Fix the login page",
            description: "Two customers can't sign in.",
          },
        },
      ],
      email,
      logger,
    });

    const text = vi.mocked(postMessageWithJoin).mock.calls[0]?.[2].text;
    expect(text).toContain("Create Linear issue");
    expect(text).toContain("Team: Engineering");
    expect(text).toContain("Title: Fix the login page");
    expect(text).toContain("Description: Two customers can't sign in.");
  });

  it("keeps Telegram button payloads within Telegram's 64-byte limit", async () => {
    prisma.messagingChannel.findMany.mockResolvedValue([
      telegramChannel,
    ] as any);

    await sendApprovalRequests({
      emailAccountId: "account-1",
      ruleName: "Receipts",
      actions: [forwardAction],
      email,
      logger,
    });

    expect(telegramFetch).toHaveBeenCalledWith(
      "sendMessage",
      expect.objectContaining({
        reply_markup: {
          inline_keyboard: [
            [
              expect.objectContaining({ text: "Approve" }),
              expect.objectContaining({ text: "Reject" }),
            ],
          ],
        },
      }),
    );
    expect(prisma.executedAction.update).toHaveBeenCalledTimes(1);
  });

  it("skips channels that can no longer post", async () => {
    prisma.messagingChannel.findMany.mockResolvedValue([
      { ...slackChannel, accessToken: null },
    ] as any);

    await sendApprovalRequests({
      emailAccountId: "account-1",
      ruleName: "Receipts",
      actions: [forwardAction],
      email,
      logger,
    });

    expect(postMessageWithJoin).not.toHaveBeenCalled();
    expect(prisma.executedAction.update).not.toHaveBeenCalled();
  });

  it("never throws when posting fails", async () => {
    prisma.messagingChannel.findMany.mockResolvedValue([slackChannel] as any);
    vi.mocked(postMessageWithJoin).mockRejectedValue(new Error("Slack down"));

    await expect(
      sendApprovalRequests({
        emailAccountId: "account-1",
        ruleName: "Receipts",
        actions: [forwardAction],
        email,
        logger,
      }),
    ).resolves.toBeUndefined();
    expect(prisma.executedAction.update).not.toHaveBeenCalled();
  });

  it("still posts and stores the other cards when one fails", async () => {
    prisma.messagingChannel.findMany.mockResolvedValue([slackChannel] as any);
    vi.mocked(postMessageWithJoin)
      .mockResolvedValueOnce("1700000000.000100")
      .mockRejectedValueOnce(new Error("Slack down"))
      .mockResolvedValueOnce("1700000000.000300");

    await sendApprovalRequests({
      emailAccountId: "account-1",
      ruleName: "Receipts",
      actions: ["first", "failing", "last"].map((id) => ({
        ...forwardAction,
        id,
      })),
      email,
      logger,
    });

    const stored = vi
      .mocked(prisma.executedAction.update)
      .mock.calls.map(([args]) => args);
    expect(stored).toEqual([
      {
        where: { id: "first" },
        data: { approvalNotifications: [slackDelivery] },
      },
      {
        where: { id: "last" },
        data: {
          approvalNotifications: [
            { ...slackDelivery, providerMessageId: "1700000000.000300" },
          ],
        },
      },
    ]);
  });
});

describe("handleApprovalRequestAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.executedAction.findUnique.mockResolvedValue(
      storedAction({ approvalNotifications: [slackDelivery] }),
    );
    prisma.messagingChannel.findFirst.mockResolvedValue({
      id: "slack-channel",
      provider: MessagingProvider.SLACK,
    } as any);
    prisma.messagingChannel.findMany.mockResolvedValue([
      { id: "slack-channel", accessToken: "xoxb-token" },
    ] as any);
    vi.mocked(getStopAskingSuggestions).mockResolvedValue([]);
  });

  it("approves only for the person who connected the app the card went to", async () => {
    vi.mocked(approvePendingAction).mockResolvedValue(
      ExecutedActionStatus.SUCCEEDED,
    );
    const { event } = makeSlackEvent({ actionId: APPROVE_ACTION_ID });

    await handleApprovalRequestAction({ event, logger });

    expect(prisma.messagingChannel.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { in: ["slack-channel"] },
          emailAccountId: "account-1",
          provider: MessagingProvider.SLACK,
          teamId: "T_TEAM",
          providerUserId: "U_OWNER",
          isConnected: true,
        }),
      }),
    );
    expect(approvePendingAction).toHaveBeenCalledWith(
      expect.objectContaining({
        executedActionId: ACTION_ID,
        emailAccount: {
          id: "account-1",
          email: "user@example.com",
          userId: "user-1",
        },
        provider: "google",
      }),
    );
    expect(slackChatUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "C_APPROVALS",
        ts: "1700000000.000100",
        text: expect.stringContaining("The action ran."),
      }),
    );
  });

  it("points to Approvals when this approval completes a streak", async () => {
    vi.mocked(approvePendingAction).mockResolvedValue(
      ExecutedActionStatus.SUCCEEDED,
    );
    vi.mocked(getStopAskingSuggestions).mockResolvedValue([
      {
        ruleId: "rule-1",
        ruleName: "Receipts",
        actionType: ActionType.FORWARD,
        integrationName: null,
      },
    ]);
    const { event } = makeSlackEvent({ actionId: APPROVE_ACTION_ID });

    await handleApprovalRequestAction({ event, logger });

    expect(getStopAskingSuggestions).toHaveBeenCalledWith({
      emailAccountId: "account-1",
      ruleId: "rule-1",
    });
    expect(slackChatUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining(
          `approved this ${STOP_ASKING_STREAK} times in a row`,
        ),
      }),
    );
  });

  it("rejects and shows the result on the card", async () => {
    const { event } = makeSlackEvent({ actionId: REJECT_ACTION_ID });

    await handleApprovalRequestAction({ event, logger });

    expect(rejectPendingAction).toHaveBeenCalledWith({
      executedActionId: ACTION_ID,
      emailAccountId: "account-1",
    });
    expect(approvePendingAction).not.toHaveBeenCalled();
    expect(getStopAskingSuggestions).not.toHaveBeenCalled();
    expect(slackChatUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining("Nothing was run."),
      }),
    );
  });

  it("refuses anyone who doesn't own a channel the card was sent to", async () => {
    prisma.messagingChannel.findFirst.mockResolvedValue(null);
    const { event, postEphemeral } = makeSlackEvent({
      actionId: APPROVE_ACTION_ID,
      userId: "U_SOMEONE_ELSE",
    });

    await handleApprovalRequestAction({ event, logger });

    expect(approvePendingAction).not.toHaveBeenCalled();
    expect(rejectPendingAction).not.toHaveBeenCalled();
    expect(slackChatUpdate).not.toHaveBeenCalled();
    expect(postEphemeral).toHaveBeenCalledWith(
      expect.anything(),
      "You don't have permission to decide this request.",
      { fallbackToDM: false },
    );
  });

  it("refuses a click that carries no workspace", async () => {
    const { event } = makeSlackEvent({ actionId: APPROVE_ACTION_ID, raw: {} });

    await handleApprovalRequestAction({ event, logger });

    expect(prisma.messagingChannel.findFirst).not.toHaveBeenCalled();
    expect(approvePendingAction).not.toHaveBeenCalled();
  });

  it("shows the decision made elsewhere when the action is no longer waiting", async () => {
    vi.mocked(approvePendingAction).mockRejectedValue(
      new SafeError("This action is no longer waiting for approval."),
    );
    prisma.executedAction.findUnique
      .mockResolvedValueOnce(
        storedAction({ approvalNotifications: [slackDelivery] }),
      )
      .mockResolvedValueOnce(
        storedAction({
          approvalNotifications: [slackDelivery],
          approvalStatus: ActionApprovalStatus.REJECTED,
        }),
      );
    const { event } = makeSlackEvent({ actionId: APPROVE_ACTION_ID });

    await handleApprovalRequestAction({ event, logger });

    expect(slackChatUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining("Nothing was run."),
      }),
    );
  });

  it("leaves the card alone and says so when deciding fails", async () => {
    vi.mocked(approvePendingAction).mockRejectedValue(
      new Error("Mailbox unavailable"),
    );
    const { event, postEphemeral, editMessage } = makeSlackEvent({
      actionId: APPROVE_ACTION_ID,
    });

    await handleApprovalRequestAction({ event, logger });

    expect(slackChatUpdate).not.toHaveBeenCalled();
    expect(editMessage).not.toHaveBeenCalled();
    expect(postEphemeral).toHaveBeenCalledWith(
      expect.anything(),
      "Something went wrong. Try again, or decide in Inbox Zero.",
      { fallbackToDM: false },
    );
  });
});

describe("updateApprovalRequestCards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("updates every stored card in each app", async () => {
    prisma.executedAction.findMany.mockResolvedValue([
      storedAction({
        approvalNotifications: [slackDelivery, teamsDelivery],
        approvalStatus: ActionApprovalStatus.EXPIRED,
      }),
    ] as any);
    prisma.messagingChannel.findMany.mockResolvedValue([
      { id: "slack-channel", accessToken: "xoxb-token" },
      { id: "teams-channel", accessToken: null },
    ] as any);

    await updateApprovalRequestCards({
      executedActionIds: [ACTION_ID],
      decision: "EXPIRED",
      logger,
    });

    expect(slackChatUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        ts: "1700000000.000100",
        text: expect.stringContaining("Expired"),
      }),
    );
    expect(teamsAdapter.editMessage).toHaveBeenCalledWith(
      "teams-thread",
      "teams-message",
      expect.anything(),
    );
    expect(
      JSON.stringify(teamsAdapter.editMessage.mock.calls[0]?.[2]),
    ).toContain("Expired");
  });

  it("skips cards in apps that were disconnected", async () => {
    prisma.executedAction.findMany.mockResolvedValue([
      storedAction({ approvalNotifications: [slackDelivery] }),
    ] as any);
    prisma.messagingChannel.findMany.mockResolvedValue([]);

    await updateApprovalRequestCards({
      executedActionIds: [ACTION_ID],
      decision: "REJECTED",
      logger,
    });

    expect(slackChatUpdate).not.toHaveBeenCalled();
  });
});

function storedAction(
  overrides: Partial<{
    approvalNotifications: unknown;
    approvalStatus: ActionApprovalStatus;
    executionStatus: ExecutedActionStatus | null;
  }> = {},
) {
  return {
    ...forwardAction,
    approvalStatus: ActionApprovalStatus.PENDING,
    executionStatus: null,
    approvalNotifications: null,
    executedRule: {
      ruleId: "rule-1",
      rule: { name: "Receipts" },
      emailAccount: {
        id: "account-1",
        email: "user@example.com",
        userId: "user-1",
        account: { provider: "google" },
      },
    },
    ...overrides,
  } as any;
}

function makeSlackEvent({
  actionId,
  userId = "U_OWNER",
  raw = { team: { id: "T_TEAM" } },
}: {
  actionId: string;
  userId?: string;
  raw?: unknown;
}) {
  const postEphemeral = vi.fn().mockResolvedValue(undefined);
  const editMessage = vi.fn().mockResolvedValue(undefined);
  const event = {
    actionId,
    value: ACTION_ID,
    user: { userId },
    raw,
    threadId: "slack:C_APPROVALS:1700000000.000100",
    messageId: "1700000000.000100",
    adapter: { name: "slack", editMessage },
    thread: { postEphemeral, post: vi.fn() },
  };
  return { event: event as any, postEphemeral, editMessage };
}
