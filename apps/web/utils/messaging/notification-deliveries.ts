import { z } from "zod";
import { MessagingProvider } from "@/generated/prisma/enums";

// Where a chat-app message was posted, so it can be updated after the user acts.
const messagingNotificationDeliverySchema = z.object({
  messagingChannelId: z.string(),
  provider: z.nativeEnum(MessagingProvider),
  providerThreadId: z.string(),
  providerMessageId: z.string(),
});

export type MessagingNotificationDelivery = z.infer<
  typeof messagingNotificationDeliverySchema
>;

export function parseMessagingNotificationDeliveries(
  value: unknown,
): MessagingNotificationDelivery[] {
  const parsed = messagingNotificationDeliverySchema.array().safeParse(value);
  return parsed.success ? parsed.data : [];
}
