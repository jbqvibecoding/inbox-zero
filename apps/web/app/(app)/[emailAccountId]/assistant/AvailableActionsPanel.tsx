import { ActionType } from "@/generated/prisma/enums";
import type { GetMessagingChannelsResponse } from "@/app/api/user/messaging-channels/route";
import { Card, CardContent } from "@/components/ui/card";
import { getActionIcon } from "@/utils/action-display";
import { SectionHeader } from "@/components/Typography";
import { useAccount } from "@/providers/EmailAccountProvider";
import { useMessagingChannels } from "@/hooks/useMessagingChannels";
import {
  getAvailableActions,
  getExtraActions,
} from "@/utils/ai/rule/create-rule-schema";
import { TooltipExplanation } from "@/components/TooltipExplanation";
import { getMessagingProviderName } from "@/utils/messaging/platforms";
import { getConnectedRuleNotificationChannels } from "@/utils/messaging/routes";
import { INTEGRATION_TOOL_SPECS } from "@/utils/mcp/tool-specs";
import { useIntegrationActionsEnabled } from "@/hooks/useFeatureFlags";

const actionNames: Record<Exclude<ActionType, "INTEGRATION">, string> = {
  [ActionType.LABEL]: "Label",
  [ActionType.MOVE_FOLDER]: "Move to folder",
  [ActionType.ARCHIVE]: "Archive",
  [ActionType.DELETE]: "Delete",
  [ActionType.DRAFT_EMAIL]: "Draft replies",
  [ActionType.DRAFT_MESSAGING_CHANNEL]: "Draft replies",
  [ActionType.REPLY]: "Send replies",
  [ActionType.FORWARD]: "Forward",
  [ActionType.MARK_READ]: "Mark as read",
  [ActionType.STAR]: "Star",
  [ActionType.MARK_SPAM]: "Mark as spam",
  [ActionType.SEND_EMAIL]: "Send email",
  [ActionType.CALL_WEBHOOK]: "Call webhook",
  [ActionType.DIGEST]: "Add to digest",
  [ActionType.NOTIFY_MESSAGING_CHANNEL]: "Notify",
  [ActionType.NOTIFY_SENDER]: "Notify sender",
};

const actionTooltips: Partial<Record<ActionType, string>> = {
  [ActionType.CALL_WEBHOOK]:
    "For developers: trigger external integrations by sending email data to a custom URL",
  [ActionType.DIGEST]:
    "Group emails together and receive them as a daily summary",
};

export function AvailableActionsPanel() {
  const { emailAccountId, provider } = useAccount();
  const integrationActionsEnabled = useIntegrationActionsEnabled();
  const { data: messagingChannelsData } = useMessagingChannels(emailAccountId);
  const notifyActionName = getNotifyActionName(messagingChannelsData);

  return (
    <Card className="h-fit bg-slate-50 dark:bg-slate-900 hidden sm:block">
      <CardContent className="pt-4">
        <div className="grid gap-2">
          <ActionSection
            actions={[
              ...getAvailableActions(provider),
              ...getExtraActions({
                integrationActionsEnabled,
              }),
            ]}
            notifyActionName={notifyActionName}
            title="Available Actions"
          />
        </div>
      </CardContent>
    </Card>
  );
}

function ActionSection({
  title,
  actions,
  notifyActionName,
}: {
  title: string;
  actions: ActionType[];
  notifyActionName: string;
}) {
  return (
    <div>
      <SectionHeader>{title}</SectionHeader>
      <div className="grid gap-2 mt-1">
        {actions.flatMap((actionType) => {
          const Icon = getActionIcon(actionType);
          const tooltip = actionTooltips[actionType];
          return getActionNames(actionType, notifyActionName).map((name) => (
            <div key={name} className="flex items-center gap-2">
              <Icon className="size-3.5 text-muted-foreground" />
              <span className="text-sm">{name}</span>
              {tooltip && <TooltipExplanation text={tooltip} size="sm" />}
            </div>
          ));
        })}
      </div>
    </div>
  );
}

function getActionNames(actionType: ActionType, notifyActionName: string) {
  switch (actionType) {
    case ActionType.INTEGRATION:
      return INTEGRATION_TOOL_SPECS.map((spec) => spec.actionLabel);
    case ActionType.NOTIFY_MESSAGING_CHANNEL:
      return [notifyActionName];
    default:
      return [actionNames[actionType]];
  }
}

function getNotifyActionName(
  messagingChannelsData: GetMessagingChannelsResponse | undefined,
) {
  const connectedChannels = getConnectedRuleNotificationChannels(
    messagingChannelsData?.channels,
  );
  const providers =
    connectedChannels.length > 0
      ? connectedChannels.map((channel) => channel.provider)
      : (messagingChannelsData?.availableProviders ?? []);
  const providerNames = Array.from(
    new Set(providers.map(getMessagingProviderName)),
  );

  return providerNames.length > 0
    ? `Notify on ${formatProviderList(providerNames)}`
    : "Notify";
}

function formatProviderList(providerNames: string[]) {
  if (providerNames.length === 1) return providerNames[0];
  if (providerNames.length === 2) return providerNames.join(" or ");

  return `${providerNames.slice(0, -1).join(", ")}, or ${providerNames.at(-1)}`;
}
