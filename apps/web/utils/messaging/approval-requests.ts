import {
  Actions,
  Button,
  Card,
  CardText,
  LinkButton,
  type ActionEvent,
  type CardChild,
  type CardElement,
} from "chat";
import { cardToBlockKit, cardToFallbackText } from "@chat-adapter/slack";
import * as he from "he";
import { env } from "@/env";
import type { ExecutedAction, Prisma } from "@/generated/prisma/client";
import {
  ActionType,
  MessagingProvider,
  MessagingRoutePurpose,
  MessagingRouteTargetType,
} from "@/generated/prisma/enums";
import {
  APPROVAL_DECISION_MESSAGES,
  type ApprovalDecision,
  getApprovalDecision,
  STOP_ASKING_STREAK,
} from "@/utils/action-approval";
import {
  approvePendingAction,
  getStopAskingSuggestions,
  rejectPendingAction,
} from "@/utils/action-approval.server";
import { getActionLabel } from "@/utils/action-display";
import { SafeError } from "@/utils/error";
import type { Logger } from "@/utils/logger";
import { emailToContent } from "@/utils/mail";
import {
  getIntegrationActionDetails,
  getIntegrationActionDisplayValue,
} from "@/utils/mcp/tool-specs";
import {
  getSlackTeamId,
  getTeamsTeamId,
  getTelegramChatId,
} from "@/utils/messaging/action-event-identifiers";
import { isMessagingChannelOperational } from "@/utils/messaging/channel-validity";
import { getMessagingAdapterRegistry } from "@/utils/messaging/chat-sdk/adapters";
import {
  type MessagingNotificationDelivery,
  parseMessagingNotificationDeliveries,
} from "@/utils/messaging/notification-deliveries";
import { createSlackClient } from "@/utils/messaging/providers/slack/client";
import { escapeSlackText } from "@/utils/messaging/providers/slack/format";
import {
  disableSlackLinkUnfurls,
  postMessageWithJoin,
  resolveSlackRouteDestination,
} from "@/utils/messaging/providers/slack/send";
import { TEAMS_AI_GENERATED_CONTENT_NOTICE } from "@/utils/messaging/providers/teams/ai-content-notice";
import { escapeTelegramMarkdown } from "@/utils/messaging/providers/telegram/format";
import {
  getMessagingRoute,
  getMessagingRouteWhere,
} from "@/utils/messaging/routes";
import { prefixPath } from "@/utils/path";
import prisma from "@/utils/prisma";
import { removeExcessiveWhitespace, truncate } from "@/utils/string";
import type { ParsedMessage } from "@/utils/types";

// Short ids: Telegram caps a button's payload (id plus value) at 64 bytes.
const APPROVE_ACTION_ID = "approval_ok";
const REJECT_ACTION_ID = "approval_no";

export const APPROVAL_REQUEST_ACTION_IDS = [
  APPROVE_ACTION_ID,
  REJECT_ACTION_ID,
] as const;

const EMAIL_PREVIEW_MAX_CHARS = 400;
const ACTION_CONTENT_PREVIEW_MAX_CHARS = 800;

const TONE_EMOJI = { success: "✅", info: "ℹ️", error: "⚠️" } as const;

type ApprovalCardAction = Pick<
  ExecutedAction,
  | "id"
  | "type"
  | "to"
  | "cc"
  | "bcc"
  | "subject"
  | "content"
  | "url"
  | "integrationName"
  | "integrationToolName"
  | "integrationArgs"
>;

type ApprovalEmail = Pick<
  ParsedMessage,
  "headers" | "snippet" | "textPlain" | "textHtml"
>;

type ApprovalChannel = Prisma.MessagingChannelGetPayload<{
  select: typeof approvalChannelSelect;
}>;

type StoredApprovalAction = Prisma.ExecutedActionGetPayload<{
  select: typeof storedApprovalActionSelect;
}>;

const approvalChannelSelect = {
  id: true,
  provider: true,
  isConnected: true,
  accessToken: true,
  teamId: true,
  providerUserId: true,
  routes: { select: { purpose: true, targetType: true, targetId: true } },
} satisfies Prisma.MessagingChannelSelect;

const storedApprovalActionSelect = {
  id: true,
  type: true,
  to: true,
  cc: true,
  bcc: true,
  subject: true,
  content: true,
  url: true,
  integrationName: true,
  integrationToolName: true,
  integrationArgs: true,
  approvalStatus: true,
  executionStatus: true,
  approvalNotifications: true,
  executedRule: {
    select: {
      ruleId: true,
      rule: { select: { name: true } },
      emailAccount: {
        select: {
          id: true,
          email: true,
          userId: true,
          account: { select: { provider: true } },
        },
      },
    },
  },
} satisfies Prisma.ExecutedActionSelect;

// Posts a card for each held action to every chat app the user turned
// approval requests on for. Best-effort: rule processing never waits on it.
export async function sendApprovalRequests({
  emailAccountId,
  ruleName,
  actions,
  email,
  logger,
}: {
  emailAccountId: string;
  ruleName: string;
  actions: ApprovalCardAction[];
  email: ApprovalEmail;
  logger: Logger;
}): Promise<void> {
  if (!actions.length) return;

  try {
    const channels = await prisma.messagingChannel.findMany({
      where: {
        emailAccountId,
        isConnected: true,
        ...getMessagingRouteWhere(MessagingRoutePurpose.APPROVALS),
      },
      select: approvalChannelSelect,
    });

    const deliveriesByActionId = new Map<
      string,
      MessagingNotificationDelivery[]
    >();

    await Promise.all(
      channels.map(async (channel) => {
        const deliveries = await postApprovalRequestsToChannel({
          channel,
          ruleName,
          actions,
          email,
          emailAccountId,
          logger,
        });
        for (const { actionId, delivery } of deliveries) {
          const stored = deliveriesByActionId.get(actionId) ?? [];
          stored.push(delivery);
          deliveriesByActionId.set(actionId, stored);
        }
      }),
    );

    await Promise.all(
      [...deliveriesByActionId].map(([actionId, deliveries]) =>
        prisma.executedAction.update({
          where: { id: actionId },
          data: { approvalNotifications: deliveries },
        }),
      ),
    );
  } catch (error) {
    logger.error("Failed to send approval requests", { error });
  }
}

export async function handleApprovalRequestAction({
  event,
  logger,
}: {
  event: ActionEvent;
  logger: Logger;
}): Promise<void> {
  const executedActionId = event.value?.trim();
  if (!executedActionId) return;
  if (
    event.actionId !== APPROVE_ACTION_ID &&
    event.actionId !== REJECT_ACTION_ID
  ) {
    return;
  }

  const action = await getStoredApprovalAction(executedActionId);
  if (!action) {
    await postFeedback(
      event,
      logger,
      "This approval request is no longer available.",
    );
    return;
  }

  const scope = getClickScope(event);
  const deliveries = parseMessagingNotificationDeliveries(
    action.approvalNotifications,
  );
  const emailAccount = action.executedRule.emailAccount;
  // Only the person who connected an app the card was sent to may decide,
  // so a card in a shared Slack channel can't be approved by anyone else.
  const channel = scope?.teamId
    ? await prisma.messagingChannel.findFirst({
        where: {
          id: {
            in: deliveries
              .filter((delivery) => delivery.provider === scope.provider)
              .map((delivery) => delivery.messagingChannelId),
          },
          emailAccountId: emailAccount.id,
          provider: scope.provider,
          teamId: scope.teamId,
          providerUserId: event.user.userId,
          isConnected: true,
        },
        select: { id: true, provider: true },
      })
    : null;

  if (!channel) {
    await postFeedback(
      event,
      logger,
      "You don't have permission to decide this request.",
    );
    return;
  }

  const log = logger.with({ executedActionId });

  let decision: ApprovalDecision | null;
  let approvedHere = false;
  try {
    if (event.actionId === APPROVE_ACTION_ID) {
      approvedHere = true;
      decision = await approvePendingAction({
        executedActionId,
        emailAccount: {
          id: emailAccount.id,
          email: emailAccount.email,
          userId: emailAccount.userId,
        },
        provider: emailAccount.account.provider,
        logger: log,
      });
    } else {
      await rejectPendingAction({
        executedActionId,
        emailAccountId: emailAccount.id,
      });
      decision = "REJECTED";
    }
  } catch (error) {
    if (!(error instanceof SafeError)) {
      log.error("Failed to decide approval request from chat", { error });
      await postFeedback(
        event,
        logger,
        "Something went wrong. Try again, or decide in Inbox Zero.",
      );
      return;
    }

    // Decided elsewhere first (the web, another app, or a double click).
    approvedHere = false;
    const current = await getStoredApprovalAction(executedActionId);
    decision = current ? getApprovalDecision(current) : null;
  }

  if (!decision) {
    await postFeedback(event, logger, "This request is already being run.");
    return;
  }

  const suggestStopAsking =
    approvedHere && (await completesStopAskingStreak({ action, logger: log }));
  const card = buildDecidedApprovalCard({
    action,
    decision,
    provider: channel.provider,
    suggestStopAsking,
  });
  await Promise.all([
    replaceApprovalCards({
      action,
      decision,
      deliveries,
      suggestStopAsking,
      logger: log,
    }),
    deliveries.some(
      (delivery) => delivery.providerMessageId === event.messageId,
    )
      ? null
      : editClickedCard({ event, card, logger: log }),
  ]);
}

// Shows the decision on every chat card sent for these actions. A decision
// passed in wins over the stored state, which can't tell every outcome apart.
export async function updateApprovalRequestCards({
  executedActionIds,
  decision,
  logger,
}: {
  executedActionIds: string[];
  decision?: ApprovalDecision;
  logger: Logger;
}): Promise<void> {
  if (!executedActionIds.length) return;

  try {
    const actions = await prisma.executedAction.findMany({
      where: { id: { in: executedActionIds } },
      select: storedApprovalActionSelect,
    });

    await Promise.all(
      actions.map((action) => {
        const actionDecision = decision ?? getApprovalDecision(action);
        if (!actionDecision) return null;

        return replaceApprovalCards({
          action,
          decision: actionDecision,
          deliveries: parseMessagingNotificationDeliveries(
            action.approvalNotifications,
          ),
          logger,
        });
      }),
    );
  } catch (error) {
    logger.error("Failed to update approval request cards", { error });
  }
}

async function postApprovalRequestsToChannel({
  channel,
  ruleName,
  actions,
  email,
  emailAccountId,
  logger,
}: {
  channel: ApprovalChannel;
  ruleName: string;
  actions: ApprovalCardAction[];
  email: ApprovalEmail;
  emailAccountId: string;
  logger: Logger;
}): Promise<
  Array<{ actionId: string; delivery: MessagingNotificationDelivery }>
> {
  const log = logger.with({
    messagingChannelId: channel.id,
    provider: channel.provider,
  });
  const route = getMessagingRoute(
    channel.routes,
    MessagingRoutePurpose.APPROVALS,
  );
  if (!route || !isMessagingChannelOperational(channel)) {
    log.warn("Skipping approval requests for an unusable messaging channel");
    return [];
  }

  try {
    const post = await getCardPoster({ channel, route });
    if (!post) {
      log.warn("No destination for approval requests");
      return [];
    }

    const deliveries: Array<{
      actionId: string;
      delivery: MessagingNotificationDelivery;
    }> = [];
    // One at a time, so the cards arrive in the rule's action order.
    for (const action of actions) {
      try {
        const posted = await post(
          buildApprovalRequestCard({
            action,
            ruleName,
            email,
            emailAccountId,
            provider: channel.provider,
          }),
        );
        if (!posted) continue;

        deliveries.push({
          actionId: action.id,
          delivery: {
            messagingChannelId: channel.id,
            provider: channel.provider,
            ...posted,
          },
        });
      } catch (error) {
        // A card's buttons only work once it's stored, so a failure here must
        // not lose the cards that were posted.
        log.error("Failed to post an approval request", {
          executedActionId: action.id,
          error,
        });
      }
    }
    return deliveries;
  } catch (error) {
    log.error("Failed to post approval requests", { error });
    return [];
  }
}

async function getCardPoster({
  channel,
  route,
}: {
  channel: ApprovalChannel;
  route: { targetType: MessagingRouteTargetType; targetId: string };
}): Promise<
  | ((card: CardElement) => Promise<{
      providerThreadId: string;
      providerMessageId: string;
    } | null>)
  | null
> {
  switch (channel.provider) {
    case MessagingProvider.SLACK: {
      const accessToken = channel.accessToken;
      if (!accessToken) return null;

      const destination = await resolveSlackRouteDestination({
        accessToken,
        route,
      });
      if (!destination) return null;

      const client = createSlackClient(accessToken);
      return async (card) => {
        const ts = await postMessageWithJoin(client, destination, {
          text: cardToFallbackText(card),
          blocks: cardToBlockKit(card),
        });
        return ts
          ? { providerThreadId: destination, providerMessageId: ts }
          : null;
      };
    }
    case MessagingProvider.TEAMS:
    case MessagingProvider.TELEGRAM: {
      const adapter = getLinkedAdapter(channel.provider);
      const destination = getLinkedDestination(channel, route);
      if (!adapter || !destination) return null;

      const threadId = await adapter.openDM(destination);
      return async (card) => {
        const response = await adapter.postMessage(threadId, card);
        return response.id
          ? { providerThreadId: threadId, providerMessageId: response.id }
          : null;
      };
    }
    default:
      return null;
  }
}

async function replaceApprovalCards({
  action,
  decision,
  deliveries,
  suggestStopAsking = false,
  logger,
}: {
  action: StoredApprovalAction;
  decision: ApprovalDecision;
  deliveries: MessagingNotificationDelivery[];
  suggestStopAsking?: boolean;
  logger: Logger;
}): Promise<void> {
  if (!deliveries.length) return;

  const channels = await prisma.messagingChannel.findMany({
    where: {
      id: {
        in: [
          ...new Set(deliveries.map((delivery) => delivery.messagingChannelId)),
        ],
      },
      emailAccountId: action.executedRule.emailAccount.id,
      isConnected: true,
    },
    select: { id: true, accessToken: true },
  });
  const channelsById = new Map(
    channels.map((channel) => [channel.id, channel]),
  );

  await Promise.all(
    deliveries.map(async (delivery) => {
      const channel = channelsById.get(delivery.messagingChannelId);
      if (!channel) return;

      const card = buildDecidedApprovalCard({
        action,
        decision,
        provider: delivery.provider,
        suggestStopAsking,
      });

      try {
        if (delivery.provider === MessagingProvider.SLACK) {
          if (!channel.accessToken) return;
          await createSlackClient(channel.accessToken).chat.update(
            disableSlackLinkUnfurls({
              channel: delivery.providerThreadId,
              ts: delivery.providerMessageId,
              text: cardToFallbackText(card),
              blocks: cardToBlockKit(card),
            }),
          );
          return;
        }

        const adapter = getLinkedAdapter(delivery.provider);
        if (!adapter) return;
        await adapter.editMessage(
          delivery.providerThreadId,
          delivery.providerMessageId,
          card,
        );
      } catch (error) {
        logger.warn("Failed to update an approval request card", {
          messagingChannelId: delivery.messagingChannelId,
          provider: delivery.provider,
          error,
        });
      }
    }),
  );
}

async function editClickedCard({
  event,
  card,
  logger,
}: {
  event: ActionEvent;
  card: CardElement;
  logger: Logger;
}) {
  if (!event.threadId || !event.messageId) return;

  try {
    await event.adapter.editMessage(event.threadId, event.messageId, card);
  } catch (error) {
    logger.warn("Failed to update the clicked approval request card", {
      error,
    });
  }
}

function buildApprovalRequestCard({
  action,
  ruleName,
  email,
  emailAccountId,
  provider,
}: {
  action: ApprovalCardAction;
  ruleName: string;
  email: ApprovalEmail;
  emailAccountId: string;
  provider: MessagingProvider;
}): CardElement {
  const format = (text: string) => formatUserText(text, provider);
  const children: CardChild[] = [
    CardText(`**${getActionLabel(action)}** · Rule: ${format(ruleName)}`),
  ];

  const details = getActionDetails(action, { includeContent: true });
  if (details.length) children.push(CardText(details.map(format).join("\n")));

  children.push(CardText(getEmailSummary(email, format)));
  addTeamsNotice(children, provider);

  const link = getAppLink(emailAccountId, "/automation?tab=approvals");
  children.push(
    Actions([
      Button({
        id: APPROVE_ACTION_ID,
        label: "Approve",
        style: "primary",
        value: action.id,
      }),
      Button({ id: REJECT_ACTION_ID, label: "Reject", value: action.id }),
      ...(link ? [LinkButton({ label: "Open in Inbox Zero", url: link })] : []),
    ]),
  );

  return Card({ title: "🙋 Approval needed", children });
}

function buildDecidedApprovalCard({
  action,
  decision,
  provider,
  suggestStopAsking = false,
}: {
  action: StoredApprovalAction;
  decision: ApprovalDecision;
  provider: MessagingProvider;
  suggestStopAsking?: boolean;
}): CardElement {
  const format = (text: string) => formatUserText(text, provider);
  const { tone, title, description } = APPROVAL_DECISION_MESSAGES[decision];
  const ruleName = action.executedRule.rule?.name;
  const children: CardChild[] = [
    CardText(description),
    CardText(
      ruleName
        ? `**${getActionLabel(action)}** · Rule: ${format(ruleName)}`
        : `**${getActionLabel(action)}**`,
    ),
  ];

  const details = getActionDetails(action, { includeContent: false });
  if (details.length) children.push(CardText(details.map(format).join("\n")));
  if (suggestStopAsking) {
    children.push(
      CardText(
        `You've approved this ${STOP_ASKING_STREAK} times in a row. To let it run without asking, open Approvals in Inbox Zero.`,
      ),
    );
  }
  addTeamsNotice(children, provider);

  const { ruleId, emailAccount } = action.executedRule;
  const historyLink = getAppLink(
    emailAccount.id,
    ruleId
      ? `/automation?tab=history&ruleId=${ruleId}`
      : "/automation?tab=history",
  );
  const approvalsLink = suggestStopAsking
    ? getAppLink(emailAccount.id, "/automation?tab=approvals")
    : null;
  const links = [
    approvalsLink
      ? LinkButton({ label: "Open Approvals", url: approvalsLink })
      : null,
    historyLink
      ? LinkButton({ label: "View history", url: historyLink })
      : null,
  ].filter((link) => link !== null);
  if (links.length) children.push(Actions(links));

  return Card({ title: `${TONE_EMOJI[tone]} ${title}`, children });
}

// Plain lines describing exactly what the action will do. Callers escape them.
function getActionDetails(
  action: ApprovalCardAction,
  { includeContent }: { includeContent: boolean },
): string[] {
  if (action.type === ActionType.CALL_WEBHOOK) {
    return action.url ? [`URL: ${action.url}`] : [];
  }

  if (action.type === ActionType.INTEGRATION) {
    const details = includeContent
      ? getIntegrationActionDetails(action).map(
          ({ label, value }) => `${label}: ${removeExcessiveWhitespace(value)}`,
        )
      : [getIntegrationActionDisplayValue(action)];
    return details
      .filter((detail) => detail !== null)
      .map((detail) => truncate(detail, ACTION_CONTENT_PREVIEW_MAX_CHARS));
  }

  const lines = [
    action.to ? `To: ${action.to}` : null,
    action.cc ? `Cc: ${action.cc}` : null,
    action.bcc ? `Bcc: ${action.bcc}` : null,
    action.type === ActionType.SEND_EMAIL && action.subject
      ? `Subject: ${action.subject}`
      : null,
  ].filter((line): line is string => !!line);

  const content = action.content?.trim();
  if (includeContent && content) {
    if (lines.length) lines.push("");
    lines.push(
      truncate(
        removeExcessiveWhitespace(content).trim(),
        ACTION_CONTENT_PREVIEW_MAX_CHARS,
      ),
    );
  }

  return lines;
}

function getEmailSummary(
  email: ApprovalEmail,
  format: (text: string) => string,
): string {
  const lines = [
    `**From:** ${format(email.headers.from)}`,
    `**Subject:** ${format(email.headers.subject || "(no subject)")}`,
  ];

  const preview = removeExcessiveWhitespace(
    he.decode(
      emailToContent(email, {
        maxLength: EMAIL_PREVIEW_MAX_CHARS,
        extractReply: true,
      }),
    ),
  ).trim();
  if (preview) lines.push("", format(preview));

  return lines.join("\n");
}

// Email and AI-written text can carry formatting characters, mentions, or
// fake links; escape them so the card shows them as plain text.
function formatUserText(text: string, provider: MessagingProvider): string {
  if (provider === MessagingProvider.SLACK) return escapeSlackText(text);
  if (provider === MessagingProvider.TELEGRAM) {
    return escapeTelegramMarkdown(text);
  }
  return text;
}

function addTeamsNotice(children: CardChild[], provider: MessagingProvider) {
  if (provider === MessagingProvider.TEAMS) {
    children.push(CardText(TEAMS_AI_GENERATED_CONTENT_NOTICE));
  }
}

// Telegram rejects buttons that link to plain http, such as a local server.
function getAppLink(emailAccountId: string, path: `/${string}`) {
  const url = `${env.NEXT_PUBLIC_BASE_URL.replace(/\/$/, "")}${prefixPath(emailAccountId, path)}`;
  return url.startsWith("https://") ? url : null;
}

function getLinkedAdapter(provider: MessagingProvider) {
  try {
    const { typedAdapters } = getMessagingAdapterRegistry();
    if (provider === MessagingProvider.TEAMS) return typedAdapters.teams;
    if (provider === MessagingProvider.TELEGRAM) return typedAdapters.telegram;
  } catch {
    // Not configured on this deployment.
  }
  return;
}

function getLinkedDestination(
  channel: ApprovalChannel,
  route: { targetType: MessagingRouteTargetType; targetId: string },
): string | null {
  if (route.targetType === MessagingRouteTargetType.DIRECT_MESSAGE) {
    return route.targetId;
  }
  return channel.provider === MessagingProvider.TELEGRAM
    ? channel.teamId || channel.providerUserId
    : channel.providerUserId;
}

function getClickScope(
  event: ActionEvent,
): { provider: MessagingProvider; teamId: string | null } | null {
  switch (event.adapter.name) {
    case "slack":
      return {
        provider: MessagingProvider.SLACK,
        teamId: getSlackTeamId(event.raw),
      };
    case "teams":
      return {
        provider: MessagingProvider.TEAMS,
        teamId: getTeamsTeamId(event),
      };
    case "telegram":
      return {
        provider: MessagingProvider.TELEGRAM,
        teamId: getTelegramChatId(event),
      };
    default:
      return null;
  }
}

async function getStoredApprovalAction(executedActionId: string) {
  return prisma.executedAction.findUnique({
    where: { id: executedActionId },
    select: storedApprovalActionSelect,
  });
}

async function postFeedback(event: ActionEvent, logger: Logger, text: string) {
  const thread = event.thread;
  if (!thread) return;

  try {
    if (event.adapter.name === "slack") {
      await thread.postEphemeral(event.user, text, { fallbackToDM: false });
    } else {
      await thread.post(text);
    }
  } catch (error) {
    logger.warn("Failed to post approval request feedback", {
      actionId: event.actionId,
      error,
    });
  }
}

async function completesStopAskingStreak({
  action,
  logger,
}: {
  action: StoredApprovalAction;
  logger: Logger;
}): Promise<boolean> {
  const { ruleId, emailAccount } = action.executedRule;
  if (!ruleId) return false;

  try {
    const suggestions = await getStopAskingSuggestions({
      emailAccountId: emailAccount.id,
      ruleId,
    });
    return suggestions.some(
      (suggestion) =>
        suggestion.actionType === action.type &&
        suggestion.integrationName === action.integrationName,
    );
  } catch (error) {
    logger.warn("Failed to check the approval streak", { error });
    return false;
  }
}
