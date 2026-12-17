import {
  MessagingProvider,
  type MessagingRoutePurpose,
} from "@/generated/prisma/enums";

export const SUPPORTED_AUTOMATION_MESSAGING_PROVIDERS: MessagingProvider[] = [
  MessagingProvider.SLACK,
  MessagingProvider.TEAMS,
  MessagingProvider.TELEGRAM,
];

export type AutomationMessagingChannel = {
  provider: MessagingProvider;
  isConnected: boolean;
  accessToken: string | null;
  providerUserId?: string | null;
  botUserId?: string | null;
  routes: Array<{
    purpose: MessagingRoutePurpose;
    targetId: string;
  }>;
};
